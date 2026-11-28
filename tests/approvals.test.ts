import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { setOutage } from "@/lib/mock/store";
import { callRoute, resetWorld } from "./helpers";
import { POST as refund } from "@/app/api/orders/[id]/refund/route";
import { POST as approve } from "@/app/api/approvals/[id]/approve/route";
import { POST as reject } from "@/app/api/approvals/[id]/reject/route";
import { POST as retry } from "@/app/api/approvals/[id]/retry/route";

let users: Awaited<ReturnType<typeof resetWorld>>;
beforeEach(async () => {
  users = await resetWorld();
});

async function requestAs(cookie: string, orderId: string, amountMinor?: number) {
  const res = await callRoute(refund, { method: "POST", cookie, params: { id: orderId }, body: { reason: "Customer complaint", amountMinor } });
  expect(res.status).toBe(201);
  return res.body.approval.id as string;
}
const approveAs = (cookie: string, id: string) => callRoute(approve, { method: "POST", cookie, params: { id }, body: { note: "ok" } });

describe("refund approvals", () => {
  it("operator and viewer cannot approve (403); nothing executes", async () => {
    const id = await requestAs(users.operator.cookie, "NC-1002");
    expect((await approveAs(users.operator.cookie, id)).status).toBe(403);
    expect((await approveAs(users.viewer.cookie, id)).status).toBe(403);
    expect((await callRoute(reject, { method: "POST", cookie: users.operator.cookie, params: { id }, body: { note: "no" } })).status).toBe(403);
    const a = await prisma.approval.findUniqueOrThrow({ where: { id } });
    expect(a.status).toBe("PENDING");
    expect(await prisma.mockRecord.count({ where: { collection: "refunds" } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "approval.approve", outcome: "DENIED" } })).toBe(2);
  });

  it("executes the refund via the Payment API only after manager approval", async () => {
    const id = await requestAs(users.operator.cookie, "NC-1002", 50000);
    expect(await prisma.refund.count()).toBe(0);
    const res = await approveAs(users.manager.cookie, id);
    expect(res.status).toBe(200);
    expect(res.body.approval.status).toBe("APPROVED");
    expect(res.body.approval.executionStatus).toBe("SUCCEEDED");
    const refunds = await prisma.refund.findMany({ where: { approvalId: id } });
    expect(refunds).toHaveLength(1);
    expect(refunds[0].status).toBe("SUCCEEDED");
    expect(refunds[0].upstreamId).toMatch(/^R-/);
    expect(await prisma.mockRecord.count({ where: { collection: "refunds" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "refund.execute", outcome: "SUCCESS", actorId: users.manager.id } })).toBe(1);
  });

  it("guards against double approval", async () => {
    const id = await requestAs(users.operator.cookie, "NC-1002");
    const [a, b] = await Promise.all([approveAs(users.manager.cookie, id), approveAs(users.manager2.cookie, id)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await prisma.mockRecord.count({ where: { collection: "refunds" } })).toBe(1); // executed exactly once
    expect((await approveAs(users.manager.cookie, id)).status).toBe(409);
  });

  it("cannot approve a rejected request", async () => {
    const id = await requestAs(users.operator.cookie, "NC-1002");
    expect((await callRoute(reject, { method: "POST", cookie: users.manager.cookie, params: { id }, body: { note: "Not justified" } })).status).toBe(200);
    expect((await approveAs(users.manager2.cookie, id)).status).toBe(409);
    expect(await prisma.refund.count()).toBe(0);
  });

  it("a manager cannot approve their own request (four-eyes)", async () => {
    const id = await requestAs(users.manager.cookie, "NC-1002");
    expect((await approveAs(users.manager.cookie, id)).status).toBe(403);
    expect((await approveAs(users.manager2.cookie, id)).status).toBe(200);
  });

  it("records a provider-side failed refund (NC-1010 returns status failed)", async () => {
    const id = await requestAs(users.operator.cookie, "NC-1010");
    const res = await approveAs(users.manager.cookie, id);
    expect(res.status).toBe(200);
    expect(res.body.approval.executionStatus).toBe("FAILED");
    expect(res.body.approval.executionError).toMatch(/failed/);
    expect((await prisma.refund.findFirstOrThrow({ where: { approvalId: id } })).status).toBe("FAILED");
    expect(await prisma.auditLog.count({ where: { action: "refund.execute", outcome: "FAILURE" } })).toBe(1);
  });

  it("records failure when the Payment API is down, and can be retried after recovery", async () => {
    const id = await requestAs(users.operator.cookie, "NC-1002");
    await setOutage("payments", true);
    const res = await approveAs(users.manager.cookie, id);
    expect(res.body.approval.status).toBe("APPROVED");
    expect(res.body.approval.executionStatus).toBe("FAILED");
    expect(await prisma.integrationError.count({ where: { service: "payments", statusCode: 503 } })).toBeGreaterThan(0);
    await setOutage("payments", false);
    const again = await callRoute(retry, { method: "POST", cookie: users.manager.cookie, params: { id } });
    expect(again.status).toBe(200);
    expect(again.body.approval.executionStatus).toBe("SUCCEEDED");
  });

  it("fails execution if the upstream says the order is not refundable (stale local state)", async () => {
    // Local projection says cancelled (e.g. webhook) but the Commerce mock still has it processing -> Payment API 409.
    await prisma.order.update({ where: { id: "NC-1004" }, data: { status: "cancelled", statusSource: "webhook" } });
    const id = await requestAs(users.operator.cookie, "NC-1004");
    const res = await approveAs(users.manager.cookie, id);
    expect(res.body.approval.executionStatus).toBe("FAILED");
    expect(res.body.approval.executionError).toMatch(/409/);
  });
});
