/**
 * Imports and reconciles Commerce, Payment and Shipping data into the local projection.
 * Idempotent: only rows whose data actually changed are written; running twice yields no changes.
 * Each source is fetched independently, so one service being down produces a PARTIAL run while
 * the others still update (and the app keeps serving whatever is cached).
 */
import type { Prisma, WorkflowTrigger } from "@prisma/client";
import { prisma } from "../db";
import { conflict } from "../errors";
import { commerce, payments, shipping } from "../integrations/services";
import type { UpOrder, UpPayment, UpRefund, UpShipment, UpTicket } from "../integrations/services";
import { fireTrigger } from "./workflows";

type Counts = { fetched: number; created: number; updated: number; unchanged: number; skipped: number; drift: number };
const counts = (): Counts => ({ fetched: 0, created: 0, updated: 0, unchanged: 0, skipped: 0, drift: 0 });

type StatusLocal = { status: string; statusSource: string; lastEventAt: Date | null; upstreamStatus: string | null };

/**
 * Conflict rule between upstream snapshots and locally-applied webhook/app changes:
 * - local status came from sync            -> upstream wins
 * - local came from a webhook/app action   -> upstream wins only if it carries a newer timestamp
 *                                             (only shipments have updated_at); otherwise keep local
 *                                             and remember upstreamStatus so the drift is visible.
 * - values equal                           -> converged; source resets to "sync".
 */
export function reconcileStatus(local: StatusLocal, upstreamStatus: string, upstreamUpdatedAt?: Date | null) {
  if (local.status === upstreamStatus) {
    return { status: local.status, statusSource: "sync", upstreamStatus, statusChanged: false, drift: false };
  }
  const upstreamIsNewer = !!upstreamUpdatedAt && (!local.lastEventAt || upstreamUpdatedAt > local.lastEventAt);
  if (local.statusSource === "sync" || upstreamIsNewer) {
    return { status: upstreamStatus, statusSource: "sync", upstreamStatus, statusChanged: true, drift: false };
  }
  return { status: local.status, statusSource: local.statusSource, upstreamStatus, statusChanged: false, drift: true };
}

type PendingEvent = { trigger: WorkflowTrigger; orderId: string };

export async function runSync(triggeredBy: string) {
  const running = await prisma.syncRun.findFirst({ where: { status: "RUNNING", startedAt: { gt: new Date(Date.now() - 2 * 60_000) } } });
  if (running) throw conflict("A sync is already running", { syncRunId: running.id });

  const run = await prisma.syncRun.create({ data: { triggeredBy } });
  const opts = { syncRunId: run.id };
  const sources = ["customers", "orders", "payments", "shipments", "refunds", "tickets"] as const;
  const [customersR, ordersR, paymentsR, shipmentsR, refundsR, ticketsR] = await Promise.allSettled([
    commerce.listCustomers(opts),
    commerce.listOrders(opts),
    payments.listTransactions(opts),
    shipping.listShipments(opts),
    payments.listRefunds(opts),
    commerce.listTickets(opts),
  ]);

  const stats: Record<string, Counts | { error: string }> = {};
  const events: PendingEvent[] = [];
  const failed: string[] = [];
  const fail = (name: string, r: PromiseRejectedResult) => {
    failed.push(name);
    stats[name] = { error: (r.reason as Error).message };
  };

  try {
    if (customersR.status === "fulfilled") stats.customers = await syncCustomers(customersR.value);
    else fail("customers", customersR);
    if (ordersR.status === "fulfilled") stats.orders = await syncOrders(ordersR.value, events);
    else fail("orders", ordersR);
    if (paymentsR.status === "fulfilled") stats.payments = await syncPayments(paymentsR.value, events);
    else fail("payments", paymentsR);
    if (shipmentsR.status === "fulfilled") stats.shipments = await syncShipments(shipmentsR.value, events);
    else fail("shipments", shipmentsR);
    if (refundsR.status === "fulfilled") stats.refunds = await syncRefunds(refundsR.value);
    else fail("refunds", refundsR);
    if (ticketsR.status === "fulfilled") stats.tickets = await syncTickets(ticketsR.value);
    else fail("tickets", ticketsR);
  } catch (e) {
    await prisma.syncRun.update({ where: { id: run.id }, data: { status: "FAILED", error: (e as Error).message, stats, finishedAt: new Date() } });
    throw e;
  }

  const status = failed.length === 0 ? "SUCCEEDED" : failed.length === sources.length ? "FAILED" : "PARTIAL";
  const finished = await prisma.syncRun.update({
    where: { id: run.id },
    data: { status, stats: stats as Prisma.InputJsonValue, error: failed.length ? `Failed sources: ${failed.join(", ")}` : null, finishedAt: new Date() },
  });

  // Status changes detected on existing records fire workflows (not the first import).
  for (const ev of events) await fireTrigger(ev.trigger, ev.orderId, { eventId: `sync:${run.id}` });

  return { ...finished, triggeredWorkflows: events.length };
}

async function syncCustomers(rows: { id: string; name: string; email: string }[]) {
  const c = counts();
  c.fetched = rows.length;
  const existing = new Map((await prisma.customer.findMany()).map((x) => [x.id, x]));
  const writes: Prisma.PrismaPromise<unknown>[] = [];
  for (const r of rows) {
    const cur = existing.get(r.id);
    if (!cur) {
      writes.push(prisma.customer.create({ data: { id: r.id, name: r.name, email: r.email } }));
      c.created++;
    } else if (cur.name !== r.name || cur.email !== r.email) {
      writes.push(prisma.customer.update({ where: { id: r.id }, data: { name: r.name, email: r.email, lastSyncedAt: new Date() } }));
      c.updated++;
    } else c.unchanged++;
  }
  await prisma.$transaction(writes);
  return c;
}

async function syncOrders(rows: UpOrder[], events: PendingEvent[]) {
  const c = counts();
  c.fetched = rows.length;
  const customerIds = new Set((await prisma.customer.findMany({ select: { id: true } })).map((x) => x.id));
  const existing = new Map((await prisma.order.findMany()).map((x) => [x.id, x]));
  const writes: Prisma.PrismaPromise<unknown>[] = [];
  const now = new Date();
  for (const r of rows) {
    if (!customerIds.has(r.customer_id)) {
      c.skipped++; // customer unknown (e.g. customers endpoint failed on first import)
      continue;
    }
    const base = { customerId: r.customer_id, amountMinor: r.amount_minor, currency: r.currency, channel: r.channel, placedAt: new Date(r.created_at) };
    const cur = existing.get(r.id);
    if (!cur) {
      writes.push(prisma.order.create({ data: { id: r.id, ...base, status: r.status, upstreamStatus: r.status } }));
      c.created++;
      continue;
    }
    const s = reconcileStatus(cur, r.status);
    const fieldsChanged =
      cur.customerId !== base.customerId || cur.amountMinor !== base.amountMinor || cur.currency !== base.currency ||
      cur.channel !== base.channel || cur.placedAt.getTime() !== base.placedAt.getTime();
    const metaChanged = cur.statusSource !== s.statusSource || cur.upstreamStatus !== s.upstreamStatus;
    if (s.drift) c.drift++;
    if (!fieldsChanged && !s.statusChanged && !metaChanged) {
      c.unchanged++;
      continue;
    }
    writes.push(
      prisma.order.update({
        where: { id: r.id },
        data: { ...base, status: s.status, statusSource: s.statusSource, upstreamStatus: s.upstreamStatus, lastSyncedAt: now, ...(s.statusChanged ? { statusChangedAt: now } : {}) },
      }),
    );
    c.updated++;
    if (s.statusChanged && s.status === "cancelled") events.push({ trigger: "ORDER_CANCELLED", orderId: r.id });
  }
  await prisma.$transaction(writes);
  return c;
}

async function syncPayments(rows: UpPayment[], events: PendingEvent[]) {
  const c = counts();
  c.fetched = rows.length;
  const orderIds = new Set((await prisma.order.findMany({ select: { id: true } })).map((x) => x.id));
  const existing = new Map((await prisma.payment.findMany()).map((x) => [x.id, x]));
  const writes: Prisma.PrismaPromise<unknown>[] = [];
  const now = new Date();
  for (const r of rows) {
    if (!orderIds.has(r.order_id)) {
      c.skipped++;
      continue;
    }
    const cur = existing.get(r.id);
    const base = { orderId: r.order_id, amountMinor: r.amount_minor, currency: r.currency };
    if (!cur) {
      writes.push(prisma.payment.create({ data: { id: r.id, ...base, status: r.status, upstreamStatus: r.status } }));
      c.created++;
      continue;
    }
    const s = reconcileStatus(cur, r.status);
    const fieldsChanged = cur.orderId !== base.orderId || cur.amountMinor !== base.amountMinor || cur.currency !== base.currency;
    const metaChanged = cur.statusSource !== s.statusSource || cur.upstreamStatus !== s.upstreamStatus;
    if (s.drift) c.drift++;
    if (!fieldsChanged && !s.statusChanged && !metaChanged) {
      c.unchanged++;
      continue;
    }
    writes.push(
      prisma.payment.update({
        where: { id: r.id },
        data: { ...base, status: s.status, statusSource: s.statusSource, upstreamStatus: s.upstreamStatus, lastSyncedAt: now, ...(s.statusChanged ? { statusChangedAt: now } : {}) },
      }),
    );
    c.updated++;
    if (s.statusChanged && s.status === "failed") events.push({ trigger: "PAYMENT_FAILED", orderId: r.order_id });
  }
  await prisma.$transaction(writes);
  return c;
}

async function syncShipments(rows: UpShipment[], events: PendingEvent[]) {
  const c = counts();
  c.fetched = rows.length;
  const orderIds = new Set((await prisma.order.findMany({ select: { id: true } })).map((x) => x.id));
  const existing = new Map((await prisma.shipment.findMany()).map((x) => [x.id, x]));
  const writes: Prisma.PrismaPromise<unknown>[] = [];
  const now = new Date();
  for (const r of rows) {
    if (!orderIds.has(r.order_id)) {
      c.skipped++;
      continue;
    }
    const upstreamUpdatedAt = new Date(r.updated_at);
    const cur = existing.get(r.id);
    if (!cur) {
      writes.push(prisma.shipment.create({ data: { id: r.id, orderId: r.order_id, status: r.status, upstreamStatus: r.status, upstreamUpdatedAt } }));
      c.created++;
      continue;
    }
    const s = reconcileStatus(cur, r.status, upstreamUpdatedAt);
    const fieldsChanged = cur.orderId !== r.order_id || cur.upstreamUpdatedAt?.getTime() !== upstreamUpdatedAt.getTime();
    const metaChanged = cur.statusSource !== s.statusSource || cur.upstreamStatus !== s.upstreamStatus;
    if (s.drift) c.drift++;
    if (!fieldsChanged && !s.statusChanged && !metaChanged) {
      c.unchanged++;
      continue;
    }
    writes.push(
      prisma.shipment.update({
        where: { id: r.id },
        data: { orderId: r.order_id, upstreamUpdatedAt, status: s.status, statusSource: s.statusSource, upstreamStatus: s.upstreamStatus, lastSyncedAt: now, ...(s.statusChanged ? { statusChangedAt: now } : {}) },
      }),
    );
    c.updated++;
    if (s.statusChanged) events.push({ trigger: "SHIPMENT_UPDATED", orderId: r.order_id });
  }
  await prisma.$transaction(writes);
  return c;
}

const refundStatus = (s: string) => (s === "succeeded" ? "SUCCEEDED" : s === "failed" ? "FAILED" : "UNKNOWN") as "SUCCEEDED" | "FAILED" | "UNKNOWN";

/** Refunds created upstream. Also resolves local refunds whose outcome was UNKNOWN (e.g. request timed out). */
async function syncRefunds(rows: UpRefund[]) {
  const c = counts();
  c.fetched = rows.length;
  const orderIds = new Set((await prisma.order.findMany({ select: { id: true } })).map((x) => x.id));
  for (const r of rows) {
    const status = refundStatus(r.status);
    const cur = await prisma.refund.findUnique({ where: { upstreamId: r.id } });
    if (cur) {
      if (cur.status === status && cur.amountMinor === r.amount_minor) c.unchanged++;
      else {
        await prisma.refund.update({ where: { id: cur.id }, data: { status, amountMinor: r.amount_minor } });
        c.updated++;
      }
      continue;
    }
    if (!orderIds.has(r.order_id)) {
      c.skipped++;
      continue;
    }
    const unknown = await prisma.refund.findFirst({ where: { orderId: r.order_id, amountMinor: r.amount_minor, status: "UNKNOWN", upstreamId: null } });
    if (unknown) {
      await prisma.$transaction([
        prisma.refund.update({ where: { id: unknown.id }, data: { upstreamId: r.id, status } }),
        ...(unknown.approvalId
          ? [prisma.approval.update({ where: { id: unknown.approvalId }, data: { executionStatus: status === "SUCCEEDED" ? "SUCCEEDED" : "FAILED", executionError: status === "SUCCEEDED" ? null : `Upstream refund ${r.id} ${r.status}` } })]
          : []),
      ]);
      c.updated++;
    } else {
      await prisma.refund.create({ data: { upstreamId: r.id, orderId: r.order_id, amountMinor: r.amount_minor, status } });
      c.created++;
    }
  }
  return c;
}

async function syncTickets(rows: UpTicket[]) {
  const c = counts();
  c.fetched = rows.length;
  const orderIds = new Set((await prisma.order.findMany({ select: { id: true } })).map((x) => x.id));
  for (const r of rows) {
    const cur = await prisma.supportTicket.findUnique({ where: { upstreamId: r.id } });
    if (cur) {
      if (cur.status === r.status && cur.reason === r.reason) c.unchanged++;
      else {
        await prisma.supportTicket.update({ where: { id: cur.id }, data: { status: r.status, reason: r.reason } });
        c.updated++;
      }
    } else if (orderIds.has(r.order_id)) {
      await prisma.supportTicket.create({ data: { upstreamId: r.id, orderId: r.order_id, reason: r.reason, status: r.status, source: "upstream" } });
      c.created++;
    } else c.skipped++;
  }
  return c;
}

/**
 * Refresh one order from all three services. Each part is independent: a failure (e.g. NC-1012's
 * shipment lookup returning 503) leaves the cached row in place and is reported as stale.
 */
export async function refreshOrder(orderId: string) {
  const [o, p, s] = await Promise.allSettled([
    commerce.getOrder(orderId, { orderId }),
    payments.getTransaction(orderId, { orderId }),
    shipping.getShipment(orderId, { orderId }),
  ]);
  const stale: { service: string; error: string }[] = [];
  const events: PendingEvent[] = [];
  const now = new Date();

  const local = await prisma.order.findUnique({ where: { id: orderId }, include: { payment: true, shipment: true } });
  if (!local) throw conflict(`Order ${orderId} is not in the local database yet — run a full sync`);

  if (o.status === "fulfilled") {
    const r = reconcileStatus(local, o.value.status);
    await prisma.order.update({
      where: { id: orderId },
      data: { amountMinor: o.value.amount_minor, channel: o.value.channel, status: r.status, statusSource: r.statusSource, upstreamStatus: r.upstreamStatus, lastSyncedAt: now, ...(r.statusChanged ? { statusChangedAt: now } : {}) },
    });
    if (r.statusChanged && r.status === "cancelled") events.push({ trigger: "ORDER_CANCELLED", orderId });
  } else stale.push({ service: "commerce", error: (o.reason as Error).message });

  if (p.status === "fulfilled" && local.payment) {
    const r = reconcileStatus(local.payment, p.value.status);
    await prisma.payment.update({
      where: { orderId },
      data: { status: r.status, statusSource: r.statusSource, upstreamStatus: r.upstreamStatus, lastSyncedAt: now, ...(r.statusChanged ? { statusChangedAt: now } : {}) },
    });
    if (r.statusChanged && r.status === "failed") events.push({ trigger: "PAYMENT_FAILED", orderId });
  } else if (p.status === "rejected") stale.push({ service: "payments", error: (p.reason as Error).message });

  if (s.status === "fulfilled" && local.shipment) {
    const upd = new Date(s.value.updated_at);
    const r = reconcileStatus(local.shipment, s.value.status, upd);
    await prisma.shipment.update({
      where: { orderId },
      data: { status: r.status, statusSource: r.statusSource, upstreamStatus: r.upstreamStatus, upstreamUpdatedAt: upd, lastSyncedAt: now, ...(r.statusChanged ? { statusChangedAt: now } : {}) },
    });
    if (r.statusChanged) events.push({ trigger: "SHIPMENT_UPDATED", orderId });
  } else if (s.status === "rejected") stale.push({ service: "shipping", error: (s.reason as Error).message });

  for (const ev of events) await fireTrigger(ev.trigger, ev.orderId, { eventId: `refresh:${orderId}:${now.getTime()}` });
  return { orderId, refreshedAt: now, stale };
}

/** Light-weight health probe of each service (no retries, short timeout). Updates service_health. */
export async function probeHealth() {
  const probe = (fn: () => Promise<unknown>) => fn().then(() => "UP" as const, () => "DOWN" as const);
  const o = { retries: 0, timeoutMs: 2500 };
  const [c, p, s] = await Promise.all([
    probe(() => commerce.listCustomers(o)),
    probe(() => payments.listRefunds(o)),
    probe(() => shipping.listShipments(o)),
  ]);
  return { commerce: c, payments: p, shipping: s, health: await prisma.serviceHealth.findMany({ orderBy: { service: "asc" } }) };
}
