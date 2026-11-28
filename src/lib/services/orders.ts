import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { can, type SessionUser } from "../auth";
import { audit } from "../audit";
import { AppError, conflict, forbidden, notFound, unprocessable } from "../errors";
import { IntegrationError } from "../integrations/client";
import { commerce } from "../integrations/services";
import { fireTrigger } from "./workflows";

/** Who is performing an operation: a logged-in employee, or the system (workflow engine). */
export type Actor = { kind: "user"; user: SessionUser } | { kind: "system"; label: string };
export const userActor = (user: SessionUser): Actor => ({ kind: "user", user });
const auditActor = (a: Actor) => (a.kind === "user" ? a.user : "system");

function assertInitiate(actor: Actor) {
  if (actor.kind === "user" && !can(actor.user, "initiate")) throw forbidden(`Role ${actor.user.role} cannot initiate operations`);
}

export const SHIPPED_SHIPMENT_STATUSES = ["shipped", "delayed", "delivered"]; // same rule as the Commerce API
export const NON_CANCELLABLE_ORDER_STATUSES = ["shipped", "delivered"];
export const REFUNDABLE_ORDER_STATUSES = ["cancelled", "delivered"];

type OrderWithRelations = Prisma.OrderGetPayload<{ include: { payment: true; shipment: true } }>;

/** Pure business rule: why an order cannot be cancelled (null = cancellable). */
export function cancelBlocker(order: Pick<OrderWithRelations, "status"> & { shipment: { status: string } | null }): string | null {
  if (order.status === "cancelled") return "Order is already cancelled";
  if (NON_CANCELLABLE_ORDER_STATUSES.includes(order.status)) return `Order is ${order.status} and cannot be cancelled`;
  if (order.shipment && SHIPPED_SHIPMENT_STATUSES.includes(order.shipment.status)) {
    return `Shipment is ${order.shipment.status}; shipped orders cannot be cancelled`;
  }
  return null;
}

/** Pure business rule: why a refund cannot be requested (null = eligible). */
export function refundBlocker(order: Pick<OrderWithRelations, "status"> & { payment: { status: string } | null }): string | null {
  if (!order.payment) return "Order has no payment record";
  if (order.payment.status !== "captured") return `Refund requires a captured payment (payment is ${order.payment.status})`;
  if (!REFUNDABLE_ORDER_STATUSES.includes(order.status)) return `Refund requires a cancelled or delivered order (order is ${order.status})`;
  return null;
}

/** Captured amount minus refunds that succeeded / may have succeeded, minus refund requests still in flight. */
export async function refundableAmount(orderId: string, tx: Prisma.TransactionClient = prisma) {
  const payment = await tx.payment.findUnique({ where: { orderId } });
  if (!payment) return 0;
  const refunded = await tx.refund.aggregate({ where: { orderId, status: { in: ["SUCCEEDED", "UNKNOWN"] } }, _sum: { amountMinor: true } });
  const reserved = await tx.approval.aggregate({
    where: { orderId, type: "REFUND", OR: [{ status: "PENDING" }, { status: "APPROVED", executionStatus: "NOT_STARTED" }] },
    _sum: { amountMinor: true },
  });
  return Math.max(0, payment.amountMinor - (refunded._sum.amountMinor ?? 0) - (reserved._sum.amountMinor ?? 0));
}

export async function getOrderOrThrow(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { payment: true, shipment: true } });
  if (!order) throw notFound(`Order ${orderId} not found`);
  return order;
}

export async function cancelOrder(actor: Actor, orderId: string, reason?: string) {
  assertInitiate(actor);
  const order = await getOrderOrThrow(orderId);
  const blocker = cancelBlocker(order);
  if (blocker) {
    await audit({ actor: auditActor(actor), action: "order.cancel", entityType: "order", entityId: orderId, outcome: "FAILURE", details: { reason: blocker } });
    throw order.status === "cancelled" ? conflict(blocker) : unprocessable(blocker);
  }

  let upstream;
  try {
    upstream = await commerce.cancelOrder(orderId, { orderId, expectedStatuses: [409] });
  } catch (e) {
    const err = e as IntegrationError;
    const msg =
      err instanceof IntegrationError && err.statusCode === 409
        ? `Commerce API rejected the cancellation (${err.message}). Local data may be stale — run a sync.`
        : `Commerce service unavailable — order was not cancelled (${(e as Error).message})`;
    await audit({ actor: auditActor(actor), action: "order.cancel", entityType: "order", entityId: orderId, outcome: "FAILURE", details: { error: msg } });
    if (err instanceof IntegrationError && err.statusCode === 409) throw conflict(msg);
    throw new AppError(503, "upstream_unavailable", msg);
  }

  const now = new Date();
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: { status: upstream.status, upstreamStatus: upstream.status, statusSource: "app", statusChangedAt: now, lastEventAt: now },
  });
  await audit({ actor: auditActor(actor), action: "order.cancel", entityType: "order", entityId: orderId, outcome: "SUCCESS", details: { reason: reason ?? null } });
  const runs = await fireTrigger("ORDER_CANCELLED", orderId, { eventId: `app:cancel:${orderId}:${now.getTime()}` });
  return { order: updated, workflowRuns: runs };
}

export async function requestRefund(actor: Actor, input: { orderId: string; amountMinor?: number | null; reason: string; via?: string }) {
  assertInitiate(actor);
  const { orderId } = input;
  const order = await getOrderOrThrow(orderId);
  const fail = async (msg: string) => {
    await audit({ actor: auditActor(actor), action: "refund.request", entityType: "order", entityId: orderId, outcome: "FAILURE", details: { reason: msg, amountMinor: input.amountMinor ?? null } });
    return unprocessable(msg);
  };
  const blocker = refundBlocker(order);
  if (blocker) throw await fail(blocker);

  // Serialize refund requests per order so two concurrent requests can't both pass the amount check.
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"refund:" + orderId}))`;
    const available = await refundableAmount(orderId, tx);
    const amount = input.amountMinor ?? available;
    if (!Number.isInteger(amount) || amount <= 0) return { error: available === 0 ? "Nothing left to refund on this order" : "Refund amount must be a positive whole number of paise" };
    if (amount > available) return { error: `Refund amount exceeds the refundable balance (${available} paise available)` };
    const approval = await tx.approval.create({
      data: {
        type: "REFUND",
        orderId,
        amountMinor: amount,
        reason: input.reason,
        requestedById: actor.kind === "user" ? actor.user.id : null,
        requestedVia: input.via ?? (actor.kind === "user" ? "manual" : actor.label),
      },
    });
    await audit({
      tx,
      actor: auditActor(actor),
      action: "refund.request",
      entityType: "approval",
      entityId: approval.id,
      outcome: "SUCCESS",
      details: { orderId, amountMinor: amount, via: approval.requestedVia },
    });
    return { approval };
  });
  if ("error" in result) throw await fail(result.error!);
  return result.approval;
}
