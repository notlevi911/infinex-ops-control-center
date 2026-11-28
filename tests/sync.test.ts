import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { setOutage } from "@/lib/mock/store";
import { reconcileStatus, runSync, refreshOrder } from "@/lib/services/sync";
import { callRoute, resetWorld } from "./helpers";
import { POST as syncRoute } from "@/app/api/sync/route";
import { GET as listOrders } from "@/app/api/orders/route";
import { GET as getOrder } from "@/app/api/orders/[id]/route";
import { GET as dashboard } from "@/app/api/dashboard/route";
import { POST as approve } from "@/app/api/approvals/[id]/approve/route";
import { POST as refund } from "@/app/api/orders/[id]/refund/route";

let users: Awaited<ReturnType<typeof resetWorld>>;
beforeEach(async () => {
  users = await resetWorld({ sync: false });
});

const snapshotCounts = async () => ({
  customers: await prisma.customer.count(),
  orders: await prisma.order.count(),
  payments: await prisma.payment.count(),
  shipments: await prisma.shipment.count(),
});

describe("sync", () => {
  it("imports all three sources and is idempotent", async () => {
    const first = await runSync("test");
    expect(first.status).toBe("SUCCEEDED");
    expect(await snapshotCounts()).toEqual({ customers: 10, orders: 60, payments: 60, shipments: 60 });
    const before = await prisma.order.findMany({ orderBy: { id: "asc" } });

    const second = await runSync("test");
    const stats = second.stats as Record<string, { created: number; updated: number; unchanged: number }>;
    for (const k of ["customers", "orders", "payments", "shipments"]) {
      expect(stats[k].created).toBe(0);
      expect(stats[k].updated).toBe(0);
    }
    expect(stats.orders.unchanged).toBe(60);
    expect(await snapshotCounts()).toEqual({ customers: 10, orders: 60, payments: 60, shipments: 60 });
    const after = await prisma.order.findMany({ orderBy: { id: "asc" } });
    expect(after.map((o) => o.updatedAt.getTime())).toEqual(before.map((o) => o.updatedAt.getTime())); // no rewrites
    expect(second.triggeredWorkflows).toBe(0);
  });

  it("viewer cannot trigger a sync", async () => {
    expect((await callRoute(syncRoute, { method: "POST", cookie: users.viewer.cookie })).status).toBe(403);
    expect((await callRoute(syncRoute, { method: "POST", cookie: users.operator.cookie })).status).toBe(200);
  });

  it("records a PARTIAL run and integration errors when one service is down, keeping other data fresh", async () => {
    await runSync("test");
    await setOutage("shipping", true);
    const run = await runSync("test");
    expect(run.status).toBe("PARTIAL");
    expect(run.error).toMatch(/shipments/);
    const errs = await prisma.integrationError.findMany({ where: { syncRunId: run.id } });
    expect(errs).toHaveLength(1);
    expect(errs[0].attempts).toBe(3); // GET retried twice with backoff
    expect((await prisma.serviceHealth.findUniqueOrThrow({ where: { service: "shipping" } })).status).toBe("DOWN");
    expect(await prisma.shipment.count()).toBe(60); // cached data kept
  });

  it("app routes still return data while a service is down", async () => {
    await runSync("test");
    await setOutage("shipping", true);
    await setOutage("payments", true);
    await setOutage("commerce", true);
    const list = await callRoute(listOrders, { cookie: users.viewer.cookie });
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(60);
    const detail = await callRoute(getOrder, { cookie: users.viewer.cookie, params: { id: "NC-1006" } });
    expect(detail.status).toBe(200);
    expect(detail.body.order.shipment.status).toBe("delayed");
    const dash = await callRoute(dashboard, { cookie: users.viewer.cookie });
    expect(dash.status).toBe(200);
    expect(dash.body.totalOrders).toBe(60);
  });

  it("NC-1012 single-shipment lookup (503) keeps the cached shipment and reports it stale", async () => {
    await runSync("test");
    const r = await refreshOrder("NC-1012");
    expect(r.stale.map((s) => s.service)).toEqual(["shipping"]);
    expect((await prisma.shipment.findUniqueOrThrow({ where: { orderId: "NC-1012" } })).status).toBe("delivered");
    expect(await prisma.integrationError.count({ where: { orderId: "NC-1012", statusCode: 503 } })).toBe(1);
    expect((await prisma.serviceHealth.findUniqueOrThrow({ where: { service: "shipping" } })).status).toBe("DEGRADED");
  });

  it("keeps a webhook-applied status that the upstream snapshot has not caught up with, and shows drift", async () => {
    await runSync("test");
    await prisma.order.update({ where: { id: "NC-1004" }, data: { status: "cancelled", statusSource: "webhook", lastEventAt: new Date("2026-11-22T10:10:00Z") } });
    const run = await runSync("test");
    const local = await prisma.order.findUniqueOrThrow({ where: { id: "NC-1004" } });
    expect(local.status).toBe("cancelled");
    expect(local.upstreamStatus).toBe("processing");
    expect((run.stats as Record<string, { drift: number }>).orders.drift).toBe(1);
  });

  it("reconcileStatus rules", () => {
    const base = { status: "delayed", upstreamStatus: "pending", lastEventAt: new Date("2026-11-22T10:00:00Z") };
    expect(reconcileStatus({ ...base, statusSource: "sync" }, "pending").status).toBe("pending");
    expect(reconcileStatus({ ...base, statusSource: "webhook" }, "pending").status).toBe("delayed");
    expect(reconcileStatus({ ...base, statusSource: "webhook" }, "pending", new Date("2026-11-21T00:00:00Z")).status).toBe("delayed");
    expect(reconcileStatus({ ...base, statusSource: "webhook" }, "shipped", new Date("2026-11-23T00:00:00Z")).status).toBe("shipped");
    expect(reconcileStatus({ ...base, statusSource: "webhook" }, "delayed")).toMatchObject({ statusSource: "sync", drift: false });
  });

  it("a timed-out refund call is recorded as UNKNOWN (never blindly retried) and reconciled by the next sync", async () => {
    await runSync("test");
    const req = await callRoute(refund, { method: "POST", cookie: users.operator.cookie, params: { id: "NC-1002" }, body: { reason: "x", amountMinor: 1000 } });
    const id = req.body.approval.id;

    // Simulate: the refund is created upstream but the response never arrives in time.
    const { transport } = await import("@/lib/integrations/client");
    const real = transport.embedded;
    const spy = vi.spyOn(transport, "embedded").mockImplementation(async (method, path, body) => {
      if (method === "POST" && path === "/payments/refunds") {
        await real(method, path, body);
        return new Promise(() => {}); // hang
      }
      return real(method, path, body);
    });
    process.env.INTEGRATION_TIMEOUT_MS = "300";
    try {
      const res = await callRoute(approve, { method: "POST", cookie: users.manager.cookie, params: { id } });
      expect(res.body.approval.executionStatus).toBe("UNKNOWN");
    } finally {
      spy.mockRestore();
      delete process.env.INTEGRATION_TIMEOUT_MS;
    }
    expect(await prisma.mockRecord.count({ where: { collection: "refunds" } })).toBe(1); // called once, no retry
    expect((await prisma.refund.findFirstOrThrow({ where: { approvalId: id } })).status).toBe("UNKNOWN");

    await runSync("test");
    const a = await prisma.approval.findUniqueOrThrow({ where: { id }, include: { refunds: true } });
    expect(a.executionStatus).toBe("SUCCEEDED");
    expect(a.refunds[0].upstreamId).toMatch(/^R-/);
  });
});
