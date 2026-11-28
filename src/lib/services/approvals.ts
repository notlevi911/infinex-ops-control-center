import { prisma } from "../db";
import { can, type SessionUser } from "../auth";
import { audit } from "../audit";
import { conflict, forbidden, notFound } from "../errors";
import { IntegrationError } from "../integrations/client";
import { payments } from "../integrations/services";
import { refundBlocker } from "./orders";

function assertManager(user: SessionUser) {
  if (!can(user, "approve")) throw forbidden(`Role ${user.role} cannot review approvals`);
}

const withRelations = { order: true, refunds: { orderBy: { createdAt: "asc" as const } }, requestedBy: { select: { email: true, name: true } }, reviewedBy: { select: { email: true, name: true } } } as const;

export async function approve(manager: SessionUser, approvalId: string, note?: string) {
  assertManager(manager);
  const approval = await prisma.approval.findUnique({ where: { id: approvalId } });
  if (!approval) throw notFound("Approval not found");
  if (approval.requestedById === manager.id) {
    await audit({ actor: manager, action: "approval.approve", entityType: "approval", entityId: approvalId, outcome: "DENIED", details: { reason: "self-approval" } });
    throw forbidden("You cannot approve a request you made yourself (four-eyes rule)");
  }
  // Atomic claim: only one reviewer can move PENDING -> APPROVED. Guards against double approval.
  const claimed = await prisma.approval.updateMany({
    where: { id: approvalId, status: "PENDING" },
    data: { status: "APPROVED", reviewedById: manager.id, reviewNote: note ?? null, reviewedAt: new Date() },
  });
  if (claimed.count === 0) throw conflict(`Approval already ${approval.status.toLowerCase()}`);
  await audit({ actor: manager, action: "approval.approve", entityType: "approval", entityId: approvalId, outcome: "SUCCESS", details: { note: note ?? null } });
  await executeRefund(manager, approvalId);
  return prisma.approval.findUniqueOrThrow({ where: { id: approvalId }, include: withRelations });
}

export async function reject(manager: SessionUser, approvalId: string, note: string) {
  assertManager(manager);
  const approval = await prisma.approval.findUnique({ where: { id: approvalId } });
  if (!approval) throw notFound("Approval not found");
  const claimed = await prisma.approval.updateMany({
    where: { id: approvalId, status: "PENDING" },
    data: { status: "REJECTED", reviewedById: manager.id, reviewNote: note, reviewedAt: new Date() },
  });
  if (claimed.count === 0) throw conflict(`Approval already ${approval.status.toLowerCase()}`);
  await audit({ actor: manager, action: "approval.reject", entityType: "approval", entityId: approvalId, outcome: "SUCCESS", details: { note } });
  return prisma.approval.findUniqueOrThrow({ where: { id: approvalId }, include: withRelations });
}

/** Re-run execution of an approved refund whose execution FAILED (e.g. payment service was down). */
export async function retryExecution(manager: SessionUser, approvalId: string) {
  assertManager(manager);
  const claimed = await prisma.approval.updateMany({
    where: { id: approvalId, status: "APPROVED", executionStatus: "FAILED" },
    data: { executionStatus: "NOT_STARTED", executionError: null },
  });
  if (claimed.count === 0) throw conflict("Only approved refunds whose execution failed can be retried");
  await audit({ actor: manager, action: "refund.retry", entityType: "approval", entityId: approvalId, outcome: "SUCCESS" });
  await executeRefund(manager, approvalId);
  return prisma.approval.findUniqueOrThrow({ where: { id: approvalId }, include: withRelations });
}

/** Calls the Payment API for an APPROVED refund and records the outcome on approval, refund and audit log. */
async function executeRefund(manager: SessionUser, approvalId: string) {
  const approval = await prisma.approval.findUniqueOrThrow({ where: { id: approvalId }, include: { order: { include: { payment: true } } } });
  const markFailed = async (error: string, details: Record<string, unknown> = {}) => {
    await prisma.approval.update({ where: { id: approvalId }, data: { executionStatus: "FAILED", executionError: error } });
    await audit({ actor: manager, action: "refund.execute", entityType: "approval", entityId: approvalId, outcome: "FAILURE", details: { orderId: approval.orderId, error, ...details } });
  };

  // Re-check eligibility at execution time: the order/payment may have changed since the request.
  const blocker = refundBlocker(approval.order);
  if (blocker) return markFailed(`No longer eligible: ${blocker}`);

  try {
    const r = await payments.createRefund(approval.orderId, approval.amountMinor, { orderId: approval.orderId, expectedStatuses: [400, 404, 409] });
    const ok = r.status === "succeeded";
    await prisma.$transaction([
      prisma.refund.create({ data: { upstreamId: r.id, orderId: approval.orderId, amountMinor: r.amount_minor, status: ok ? "SUCCEEDED" : "FAILED", approvalId } }),
      prisma.approval.update({
        where: { id: approvalId },
        data: { executionStatus: ok ? "SUCCEEDED" : "FAILED", executionError: ok ? null : `Payment provider returned refund ${r.id} with status "${r.status}"` },
      }),
    ]);
    await audit({
      actor: manager,
      action: "refund.execute",
      entityType: "approval",
      entityId: approvalId,
      outcome: ok ? "SUCCESS" : "FAILURE",
      details: { orderId: approval.orderId, refundId: r.id, refundStatus: r.status, amountMinor: r.amount_minor },
    });
  } catch (e) {
    if (e instanceof IntegrationError && e.isUncertain) {
      // We don't know whether the refund happened. Never blindly retry (could double refund);
      // record UNKNOWN and let the next sync reconcile against GET /payments/refunds.
      await prisma.$transaction([
        prisma.refund.create({ data: { orderId: approval.orderId, amountMinor: approval.amountMinor, status: "UNKNOWN", approvalId } }),
        prisma.approval.update({ where: { id: approvalId }, data: { executionStatus: "UNKNOWN", executionError: `Outcome unknown: ${e.message}. Will reconcile on next sync.` } }),
      ]);
      await audit({ actor: manager, action: "refund.execute", entityType: "approval", entityId: approvalId, outcome: "FAILURE", details: { orderId: approval.orderId, error: e.message, outcome: "unknown" } });
      return;
    }
    const status = e instanceof IntegrationError ? e.statusCode : undefined;
    await markFailed(`Payment API error${status ? ` ${status}` : ""}: ${(e as Error).message}`);
  }
}
