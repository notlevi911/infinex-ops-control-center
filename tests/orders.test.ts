import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { callRoute, resetWorld } from "./helpers";
import { POST as cancel } from "@/app/api/orders/[id]/cancel/route";
import { POST as refund } from "@/app/api/orders/[id]/refund/route";
import { GET as listOrders } from "@/app/api/orders/route";
import { cancelBlocker, refundBlocker } from "@/lib/services/orders";

let users: Awaited<ReturnType<typeof resetWorld>>;
beforeEach(async () => {
  users = await resetWorld();
});

const cancelAs = (cookie: string, id: string) => callRoute(cancel, { method: "POST", cookie, params: { id }, body: {} });
const refundAs = (cookie: string, id: string, body: object) => callRoute(refund, { method: "POST", cookie, params: { id }, body });

describe("cancellation rules", () => {
  it("blocks cancelling shipped and delivered orders", async () => {
    const shipped = await cancelAs(users.operator.cookie, "NC-1001"); // order shipped
    const delivered = await cancelAs(users.operator.cookie, "NC-1002"); // order delivered
    expect(shipped.status).toBe(422);
    expect(delivered.status).toBe(422);
    expect((await prisma.order.findUnique({ where: { id: "NC-1001" } }))!.status).toBe("shipped");
    const audits = await prisma.auditLog.findMany({ where: { action: "order.cancel", outcome: "FAILURE" } });
    expect(audits).toHaveLength(2);
  });

  it("treats a delayed shipment as shipped (same rule as the Commerce API)", () => {
    expect(cancelBlocker({ status: "processing", shipment: { status: "delayed" } })).toMatch(/delayed/);
    expect(cancelBlocker({ status: "processing", shipment: { status: "pending" } })).toBeNull();
    // Order status alone must block too, even if shipment data is missing or lagging.
    expect(cancelBlocker({ status: "shipped", shipment: null })).toMatch(/shipped/);
    expect(cancelBlocker({ status: "delivered", shipment: { status: "pending" } })).toMatch(/delivered/);
  });

  it("cancels a processing order through the Commerce API and audits it", async () => {
    const res = await cancelAs(users.operator.cookie, "NC-1004");
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe("cancelled");
    const local = await prisma.order.findUniqueOrThrow({ where: { id: "NC-1004" } });
    expect(local.status).toBe("cancelled");
    expect(local.statusSource).toBe("app");
    expect(await prisma.auditLog.count({ where: { action: "order.cancel", outcome: "SUCCESS", actorId: users.operator.id } })).toBe(1);
  });

  it("rejects cancelling an already-cancelled order with 409", async () => {
    expect((await cancelAs(users.operator.cookie, "NC-1003")).status).toBe(409);
  });

  it("viewer cannot cancel (403) and the denial is audited", async () => {
    const res = await cancelAs(users.viewer.cookie, "NC-1004");
    expect(res.status).toBe(403);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: "NC-1004" } })).status).toBe("processing");
    expect(await prisma.auditLog.count({ where: { action: "order.cancel", outcome: "DENIED" } })).toBe(1);
  });

  it("unauthenticated requests get 401", async () => {
    expect((await cancelAs("", "NC-1004")).status).toBe(401);
  });
});

describe("refund request rules", () => {
  it("blocks refunds without a captured payment", async () => {
    // NC-1007 is delivered but its payment failed; NC-1028 is cancelled with a failed payment.
    for (const id of ["NC-1007", "NC-1028"]) {
      const res = await refundAs(users.operator.cookie, id, { reason: "test" });
      expect(res.status).toBe(422);
      expect(res.body.error).toMatch(/captured payment/);
    }
    expect(await prisma.approval.count()).toBe(0);
  });

  it("blocks refunds when the order is not cancelled or delivered", async () => {
    const processing = await refundAs(users.operator.cookie, "NC-1005", { reason: "test" }); // captured but processing
    const shipped = await refundAs(users.operator.cookie, "NC-1001", { reason: "test" }); // captured but shipped
    expect(processing.status).toBe(422);
    expect(shipped.status).toBe(422);
    expect(processing.body.error).toMatch(/cancelled or delivered/);
    expect(await prisma.approval.count()).toBe(0);
  });

  it("rule helper covers all combinations", () => {
    expect(refundBlocker({ status: "delivered", payment: { status: "captured" } })).toBeNull();
    expect(refundBlocker({ status: "cancelled", payment: { status: "captured" } })).toBeNull();
    expect(refundBlocker({ status: "delivered", payment: { status: "failed" } })).not.toBeNull();
    expect(refundBlocker({ status: "processing", payment: { status: "captured" } })).not.toBeNull();
    expect(refundBlocker({ status: "delivered", payment: null })).not.toBeNull();
  });

  it("creates a PENDING approval and does not call the Payment API", async () => {
    const res = await refundAs(users.operator.cookie, "NC-1002", { reason: "Damaged item", amountMinor: 50000 });
    expect(res.status).toBe(201);
    expect(res.body.approval.status).toBe("PENDING");
    expect(res.body.approval.executionStatus).toBe("NOT_STARTED");
    expect(await prisma.refund.count()).toBe(0);
    expect(await prisma.mockRecord.count({ where: { collection: "refunds" } })).toBe(0); // nothing executed upstream
  });

  it("rejects amounts above the refundable balance, counting pending requests", async () => {
    // NC-1002 captured 175000 paise
    expect((await refundAs(users.operator.cookie, "NC-1002", { reason: "a", amountMinor: 175001 })).status).toBe(422);
    expect((await refundAs(users.operator.cookie, "NC-1002", { reason: "a", amountMinor: 100000 })).status).toBe(201);
    const over = await refundAs(users.operator.cookie, "NC-1002", { reason: "b", amountMinor: 80000 });
    expect(over.status).toBe(422);
    expect(over.body.error).toMatch(/75000 paise available/);
  });

  it("rejects invalid amounts at the API boundary", async () => {
    expect((await refundAs(users.operator.cookie, "NC-1002", { reason: "a", amountMinor: -5 })).status).toBe(400);
    expect((await refundAs(users.operator.cookie, "NC-1002", { reason: "a", amountMinor: 10.5 })).status).toBe(400);
    expect((await refundAs(users.operator.cookie, "NC-1002", { amountMinor: 100 })).status).toBe(400); // reason required
  });

  it("viewer cannot initiate a refund (403)", async () => {
    const res = await refundAs(users.viewer.cookie, "NC-1002", { reason: "x" });
    expect(res.status).toBe(403);
    expect(await prisma.approval.count()).toBe(0);
  });
});

describe("order listing", () => {
  it("paginates, filters and searches server-side", async () => {
    const page1 = await callRoute(listOrders, { cookie: users.viewer.cookie, url: "http://localhost/api/orders?pageSize=25" });
    expect(page1.body.total).toBe(60);
    expect(page1.body.items).toHaveLength(25);
    expect(page1.body.totalPages).toBe(3);
    const delayed = await callRoute(listOrders, { cookie: users.viewer.cookie, url: "http://localhost/api/orders?shipmentStatus=delayed" });
    expect(delayed.body.total).toBe(6);
    const search = await callRoute(listOrders, { cookie: users.viewer.cookie, url: "http://localhost/api/orders?q=nc-1004" });
    expect(search.body.items.map((o: { id: string }) => o.id)).toEqual(["NC-1004"]);
    const byCustomer = await callRoute(listOrders, { cookie: users.viewer.cookie, url: "http://localhost/api/orders?q=customer10@&status=delivered" });
    expect(byCustomer.body.items.every((o: { status: string; customerId: string }) => o.status === "delivered" && o.customerId === "C-010")).toBe(true);
  });
});
