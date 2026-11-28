/** Read models used by both API routes and server-rendered pages. All numbers come from the DB. */
import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { notFound } from "../errors";
import { cancelBlocker, refundableAmount, refundBlocker } from "./orders";

export type OrderListParams = { q?: string; status?: string; paymentStatus?: string; shipmentStatus?: string; page?: number; pageSize?: number };

export async function listOrders(p: OrderListParams) {
  const page = Math.max(1, p.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, p.pageSize ?? 20));
  const q = p.q?.trim();
  const where: Prisma.OrderWhereInput = {
    ...(p.status ? { status: p.status } : {}),
    ...(p.paymentStatus ? { payment: { status: p.paymentStatus } } : {}),
    ...(p.shipmentStatus ? { shipment: { status: p.shipmentStatus } } : {}),
    ...(q
      ? {
          OR: [
            { id: { contains: q, mode: "insensitive" } },
            { customer: { name: { contains: q, mode: "insensitive" } } },
            { customer: { email: { contains: q, mode: "insensitive" } } },
          ],
        }
      : {}),
  };
  const [total, items] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      include: { customer: true, payment: true, shipment: true },
      orderBy: [{ placedAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function orderDetail(orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      customer: true,
      payment: true,
      shipment: true,
      refunds: { orderBy: { createdAt: "desc" } },
      approvals: { orderBy: { createdAt: "desc" }, include: { requestedBy: { select: { email: true } }, reviewedBy: { select: { email: true } } } },
      tickets: { orderBy: { createdAt: "desc" } },
      runs: { orderBy: { createdAt: "desc" }, take: 20, include: { workflow: { select: { name: true } } } },
    },
  });
  if (!order) throw notFound(`Order ${orderId} not found`);

  const approvalIds = order.approvals.map((a) => a.id);
  const [auditEntries, webhooks, integrationErrors, refundable] = await Promise.all([
    prisma.auditLog.findMany({
      where: { OR: [{ entityType: "order", entityId: orderId }, { entityType: "approval", entityId: { in: approvalIds } }] },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
    prisma.webhookEvent.findMany({ where: { orderId }, orderBy: { occurredAt: "desc" } }),
    prisma.integrationError.findMany({ where: { orderId }, orderBy: { createdAt: "desc" }, take: 10 }),
    refundableAmount(orderId),
  ]);

  // Timeline: business events merged from several sources, newest first.
  const timeline = [
    { at: order.placedAt, kind: "order", text: `Order placed via ${order.channel}` },
    ...webhooks.map((w) => ({ at: w.occurredAt, kind: "webhook", text: `${w.type} → ${(w.payload as { data?: { status?: string } }).data?.status ?? "?"} (${w.status.toLowerCase()})` })),
    ...order.approvals.map((a) => ({ at: a.createdAt, kind: "approval", text: `Refund of ${a.amountMinor} paise requested (${a.status.toLowerCase()}${a.status === "APPROVED" ? `, execution ${a.executionStatus.toLowerCase()}` : ""})` })),
    ...order.refunds.map((r) => ({ at: r.createdAt, kind: "refund", text: `Refund ${r.upstreamId ?? "(pending id)"} ${r.status.toLowerCase()} — ${r.amountMinor} paise` })),
    ...order.tickets.map((t) => ({ at: t.createdAt, kind: "ticket", text: `Support ticket ${t.upstreamId ?? t.id} (${t.status}): ${t.reason}` })),
    ...auditEntries.filter((a) => a.action === "order.cancel").map((a) => ({ at: a.createdAt, kind: "audit", text: `Cancellation by ${a.actorLabel}: ${a.outcome.toLowerCase()}` })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());

  const drift = [
    order.upstreamStatus && order.upstreamStatus !== order.status ? `Order: local "${order.status}" vs upstream "${order.upstreamStatus}"` : null,
    order.payment?.upstreamStatus && order.payment.upstreamStatus !== order.payment.status ? `Payment: local "${order.payment.status}" vs upstream "${order.payment.upstreamStatus}"` : null,
    order.shipment?.upstreamStatus && order.shipment.upstreamStatus !== order.shipment.status ? `Shipment: local "${order.shipment.status}" vs upstream "${order.shipment.upstreamStatus}"` : null,
  ].filter(Boolean) as string[];

  return {
    order,
    audit: auditEntries,
    webhooks,
    integrationErrors,
    timeline,
    drift,
    eligibility: { cancel: cancelBlocker(order), refund: refundBlocker(order), refundableMinor: refundable },
  };
}

export async function listApprovals(status?: "PENDING" | "APPROVED" | "REJECTED") {
  return prisma.approval.findMany({
    where: status ? { status } : {},
    include: {
      order: { include: { customer: true, payment: true } },
      requestedBy: { select: { email: true, name: true } },
      reviewedBy: { select: { email: true, name: true } },
      refunds: { orderBy: { createdAt: "asc" } },
    },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    take: 200,
  });
}

export async function dashboard() {
  const [
    totalOrders,
    byStatus,
    paymentByStatus,
    shipmentByStatus,
    pendingApprovals,
    pendingApprovalSum,
    failedPayments,
    delayedShipments,
    unpaidFulfilled,
    recentRuns,
    runStats,
    recentActivity,
    lastSync,
    health,
    recentErrors,
    errorCount24h,
    openTickets,
  ] = await Promise.all([
    prisma.order.count(),
    prisma.order.groupBy({ by: ["status"], _count: { _all: true }, _sum: { amountMinor: true } }),
    prisma.payment.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.shipment.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.approval.count({ where: { status: "PENDING" } }),
    prisma.approval.aggregate({ where: { status: "PENDING" }, _sum: { amountMinor: true } }),
    prisma.order.findMany({ where: { payment: { status: "failed" } }, include: { payment: true, customer: true }, orderBy: { amountMinor: "desc" }, take: 8 }),
    prisma.order.findMany({ where: { shipment: { status: "delayed" } }, include: { shipment: true, customer: true }, orderBy: { amountMinor: "desc" }, take: 8 }),
    prisma.order.count({ where: { status: { in: ["shipped", "delivered"] }, payment: { status: "failed" } } }),
    prisma.workflowRun.findMany({ orderBy: { createdAt: "desc" }, take: 8, include: { workflow: { select: { name: true } } } }),
    prisma.workflowRun.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.auditLog.findMany({ where: { action: { not: "auth.login" } }, orderBy: { createdAt: "desc" }, take: 10 }),
    prisma.syncRun.findFirst({ orderBy: { startedAt: "desc" } }),
    prisma.serviceHealth.findMany({ orderBy: { service: "asc" } }),
    prisma.integrationError.findMany({ orderBy: { createdAt: "desc" }, take: 5 }),
    prisma.integrationError.count({ where: { createdAt: { gt: new Date(Date.now() - 24 * 3600_000) } } }),
    prisma.supportTicket.count({ where: { status: "open" } }),
  ]);
  return {
    totalOrders,
    orderStatus: byStatus.map((s) => ({ status: s.status, count: s._count._all, amountMinor: s._sum.amountMinor ?? 0 })).sort((a, b) => b.count - a.count),
    paymentStatus: paymentByStatus.map((s) => ({ status: s.status, count: s._count._all })),
    shipmentStatus: shipmentByStatus.map((s) => ({ status: s.status, count: s._count._all })),
    issues: { failedPayments, delayedShipments, unpaidFulfilled, openTickets },
    approvals: { pending: pendingApprovals, pendingAmountMinor: pendingApprovalSum._sum.amountMinor ?? 0 },
    workflows: { recentRuns, stats: Object.fromEntries(runStats.map((r) => [r.status, r._count._all])) },
    recentActivity,
    sync: { lastSync, health, recentErrors, errorCount24h },
  };
}
