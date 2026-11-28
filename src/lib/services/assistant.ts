/**
 * Rule-based operations assistant. Parses a request into an intent, then calls the SAME service
 * functions as the UI/API, so permission checks, business rules and approvals apply unchanged.
 */
import { prisma } from "../db";
import type { SessionUser } from "../auth";
import { AppError } from "../errors";
import { money } from "../format";
import { cancelOrder, requestRefund, userActor } from "./orders";
import { listApprovals, orderDetail } from "./queries";

export type Intent =
  | { kind: "delayed_shipments" }
  | { kind: "failed_payments" }
  | { kind: "pending_refunds" }
  | { kind: "orders_by_status"; status: string }
  | { kind: "investigate"; orderId: string }
  | { kind: "request_refund"; orderId: string; amountMinor?: number; reason?: string }
  | { kind: "cancel_order"; orderId: string }
  | { kind: "workflow_failures" }
  | { kind: "help" };

export type AssistantReply = {
  intent: Intent["kind"];
  text: string;
  rows?: Record<string, string | number | null>[];
  links?: { href: string; label: string }[];
  ok: boolean;
};

const ORDER_ID = /\b(?:nc-?\s?)(\d{4})\b/i;

export function parseIntent(input: string): Intent {
  const text = input.trim().toLowerCase();
  const idMatch = ORDER_ID.exec(input);
  const orderId = idMatch ? `NC-${idMatch[1]}` : undefined;

  if (orderId && /\brefund\b/.test(text) && /\b(request|issue|create|start|initiate|make|refund for|refund order|please)\b/.test(text)) {
    const amt = /(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)|([\d,]+(?:\.\d{1,2})?)\s*(?:rupees|inr|rs)\b/i.exec(input);
    const rupees = amt ? Number((amt[1] ?? amt[2]).replace(/,/g, "")) : undefined;
    const reason = /(?:because|reason[:\s])\s*(.+)$/i.exec(input)?.[1];
    return { kind: "request_refund", orderId, amountMinor: rupees ? Math.round(rupees * 100) : undefined, reason };
  }
  if (orderId && /\bcancel\b/.test(text)) return { kind: "cancel_order", orderId };
  if (orderId) return { kind: "investigate", orderId };
  if (/refund/.test(text) && /(wait|pending|approv|queue)/.test(text)) return { kind: "pending_refunds" };
  if (/pending approval|approval queue|awaiting approval/.test(text)) return { kind: "pending_refunds" };
  if (/delay/.test(text) && /(ship|deliver|order)/.test(text)) return { kind: "delayed_shipments" };
  if (/(fail|declin)/.test(text) && /pay/.test(text)) return { kind: "failed_payments" };
  if (/(fail|error)/.test(text) && /workflow|automation/.test(text)) return { kind: "workflow_failures" };
  const status = /\b(processing|shipped|delivered|cancelled|canceled)\b/.exec(text)?.[1];
  if (status && /order/.test(text)) return { kind: "orders_by_status", status: status === "canceled" ? "cancelled" : status };
  return { kind: "help" };
}

const HELP =
  'Try: "show me all delayed shipments", "which refunds are waiting for approval?", "investigate order NC-1004", "request a refund for order NC-1005", "request a refund of ₹500 for NC-1002 because damaged", "cancel order NC-1009", "show failed payments", "show delivered orders", "which workflows failed?"';

export async function ask(user: SessionUser, input: string): Promise<AssistantReply> {
  const intent = parseIntent(input);
  try {
    return await handle(user, intent);
  } catch (e) {
    if (e instanceof AppError) return { intent: intent.kind, ok: false, text: `I couldn't do that: ${e.message}.` };
    throw e;
  }
}

async function handle(user: SessionUser, intent: Intent): Promise<AssistantReply> {
  switch (intent.kind) {
    case "delayed_shipments": {
      const orders = await prisma.order.findMany({ where: { shipment: { status: "delayed" } }, include: { customer: true, shipment: true }, orderBy: { amountMinor: "desc" } });
      return {
        intent: intent.kind,
        ok: true,
        text: orders.length ? `${orders.length} order(s) have a delayed shipment.` : "No shipments are delayed right now.",
        rows: orders.map((o) => ({ order: o.id, customer: o.customer.name, amount: money(o.amountMinor), orderStatus: o.status, shipmentUpdated: o.shipment?.upstreamUpdatedAt?.toISOString().slice(0, 10) ?? null })),
        links: [{ href: "/orders?shipmentStatus=delayed", label: "Open in orders" }],
      };
    }
    case "failed_payments": {
      const orders = await prisma.order.findMany({ where: { payment: { status: "failed" } }, include: { customer: true }, orderBy: { amountMinor: "desc" } });
      const fulfilled = orders.filter((o) => ["shipped", "delivered"].includes(o.status)).length;
      return {
        intent: intent.kind,
        ok: true,
        text: `${orders.length} order(s) have a failed payment${fulfilled ? `; ${fulfilled} of them were already shipped or delivered` : ""}.`,
        rows: orders.map((o) => ({ order: o.id, customer: o.customer.name, amount: money(o.amountMinor), orderStatus: o.status })),
        links: [{ href: "/orders?paymentStatus=failed", label: "Open in orders" }],
      };
    }
    case "pending_refunds": {
      const approvals = await listApprovals("PENDING");
      const total = approvals.reduce((s, a) => s + a.amountMinor, 0);
      return {
        intent: intent.kind,
        ok: true,
        text: approvals.length ? `${approvals.length} refund(s) totalling ${money(total)} are waiting for manager approval.` : "No refunds are waiting for approval.",
        rows: approvals.map((a) => ({ order: a.orderId, amount: money(a.amountMinor), requestedBy: a.requestedBy?.email ?? a.requestedVia, reason: a.reason, requested: a.createdAt.toISOString().slice(0, 16).replace("T", " ") })),
        links: [{ href: "/approvals", label: "Open approval queue" }],
      };
    }
    case "orders_by_status": {
      const orders = await prisma.order.findMany({ where: { status: intent.status }, include: { customer: true, payment: true, shipment: true }, orderBy: { placedAt: "desc" }, take: 50 });
      return {
        intent: intent.kind,
        ok: true,
        text: `${orders.length} ${intent.status} order(s).`,
        rows: orders.map((o) => ({ order: o.id, customer: o.customer.name, amount: money(o.amountMinor), payment: o.payment?.status ?? null, shipment: o.shipment?.status ?? null })),
        links: [{ href: `/orders?status=${intent.status}`, label: "Open in orders" }],
      };
    }
    case "workflow_failures": {
      const runs = await prisma.workflowRun.findMany({ where: { status: "FAILED" }, include: { workflow: { select: { name: true } } }, orderBy: { createdAt: "desc" }, take: 20 });
      return {
        intent: intent.kind,
        ok: true,
        text: runs.length ? `${runs.length} recent failed workflow run(s).` : "No workflow runs have failed.",
        rows: runs.map((r) => ({ workflow: r.workflow.name, order: r.orderId, error: r.error, at: r.createdAt.toISOString().slice(0, 16).replace("T", " ") })),
        links: [{ href: "/workflows", label: "Open workflows" }],
      };
    }
    case "investigate": {
      const d = await orderDetail(intent.orderId);
      const o = d.order;
      const findings: string[] = [];
      if (o.payment?.status === "failed" && ["shipped", "delivered"].includes(o.status)) findings.push(`⚠ Order is ${o.status} but the payment failed — goods left without payment.`);
      else if (o.payment?.status === "failed") findings.push("⚠ Payment failed.");
      if (o.shipment?.status === "delayed") findings.push("⚠ Shipment is delayed.");
      d.drift.forEach((x) => findings.push(`⚠ Drift — ${x}.`));
      const pending = o.approvals.filter((a) => a.status === "PENDING");
      if (pending.length) findings.push(`${pending.length} refund request(s) awaiting approval (${money(pending.reduce((s, a) => s + a.amountMinor, 0))}).`);
      const failedExec = o.approvals.filter((a) => a.executionStatus === "FAILED" || a.executionStatus === "UNKNOWN");
      failedExec.forEach((a) => findings.push(`Refund execution ${a.executionStatus.toLowerCase()}: ${a.executionError}`));
      const openTickets = o.tickets.filter((t) => t.status === "open");
      if (openTickets.length) findings.push(`${openTickets.length} open support ticket(s).`);
      if (d.integrationErrors.length) findings.push(`Last integration error: ${d.integrationErrors[0].operation} — ${d.integrationErrors[0].message}.`);
      findings.push(d.eligibility.cancel ? `Cannot cancel: ${d.eligibility.cancel}.` : "Can be cancelled.");
      findings.push(d.eligibility.refund ? `Cannot refund: ${d.eligibility.refund}.` : `Refund possible up to ${money(d.eligibility.refundableMinor)} (needs manager approval).`);
      return {
        intent: intent.kind,
        ok: true,
        text: `${o.id} — ${o.customer.name}, ${money(o.amountMinor)} via ${o.channel}. Order ${o.status}, payment ${o.payment?.status ?? "none"}, shipment ${o.shipment?.status ?? "none"}.\n${findings.join("\n")}`,
        rows: d.timeline.slice(0, 8).map((t) => ({ when: t.at.toISOString().slice(0, 16).replace("T", " "), event: t.kind, detail: t.text })),
        links: [{ href: `/orders/${o.id}`, label: `Open ${o.id}` }],
      };
    }
    case "request_refund": {
      const approval = await requestRefund(userActor(user), {
        orderId: intent.orderId,
        amountMinor: intent.amountMinor ?? null,
        reason: intent.reason?.trim() || "Requested via operations assistant",
        via: "assistant",
      });
      return {
        intent: intent.kind,
        ok: true,
        text: `Refund request for ${money(approval.amountMinor)} on ${intent.orderId} created. It is PENDING manager approval — no money has moved yet.`,
        links: [{ href: "/approvals", label: "View approval queue" }, { href: `/orders/${intent.orderId}`, label: `Open ${intent.orderId}` }],
      };
    }
    case "cancel_order": {
      const r = await cancelOrder(userActor(user), intent.orderId, "Requested via operations assistant");
      return {
        intent: intent.kind,
        ok: true,
        text: `${intent.orderId} cancelled in the Commerce system.${r.workflowRuns.length ? ` ${r.workflowRuns.length} workflow(s) evaluated.` : ""}`,
        links: [{ href: `/orders/${intent.orderId}`, label: `Open ${intent.orderId}` }],
      };
    }
    case "help":
      return { intent: intent.kind, ok: true, text: `I didn't recognise that request. ${HELP}` };
  }
}
