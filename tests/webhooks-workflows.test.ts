import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { setOutage } from "@/lib/mock/store";
import { evaluate } from "@/lib/services/workflows";
import { callRoute, resetWorld } from "./helpers";
import { POST as webhook } from "@/app/api/webhooks/route";
import { POST as createWorkflow } from "@/app/api/workflows/route";
import { PATCH as patchWorkflow } from "@/app/api/workflows/[id]/route";

let users: Awaited<ReturnType<typeof resetWorld>>;
beforeEach(async () => {
  users = await resetWorld({ workflows: true });
});

const send = (body: unknown) => callRoute(webhook, { method: "POST", body });
const evt = (over: Partial<{ event_id: string; type: string; order_id: string; occurred_at: string; status: string }> = {}) => ({
  event_id: over.event_id ?? "evt-test-1",
  type: over.type ?? "shipment.updated",
  occurred_at: over.occurred_at ?? "2026-11-22T10:00:00Z",
  order_id: over.order_id ?? "NC-1016",
  data: { status: over.status ?? "delayed" },
});

describe("webhooks", () => {
  it("processes a duplicate event only once", async () => {
    const first = await send(evt({ order_id: "NC-1024", status: "delayed" })); // ₹10,000 order, pending -> delayed
    expect(first.status).toBe(200);
    expect(first.body.status).toBe("PROCESSED");
    const second = await send(evt({ order_id: "NC-1024", status: "delayed" }));
    expect(second.status).toBe(200);
    expect(second.body.status).toBe("DUPLICATE");
    expect(await prisma.webhookEvent.count()).toBe(1);
    expect(await prisma.workflowRun.count()).toBe(1); // workflows fired once
    expect(await prisma.supportTicket.count()).toBe(1);
    expect(await prisma.mockRecord.count({ where: { collection: "tickets" } })).toBe(1);
  });

  it("handles concurrent duplicate deliveries", async () => {
    const results = await Promise.all([send(evt({ event_id: "evt-c" })), send(evt({ event_id: "evt-c" })), send(evt({ event_id: "evt-c" }))]);
    expect(results.filter((r) => r.body.status === "PROCESSED")).toHaveLength(1);
    expect(await prisma.workflowRun.count()).toBe(1);
  });

  it("rejects malformed payloads with 400 and stores nothing", async () => {
    expect((await send({ event_id: "x", type: "shipment.updated" })).status).toBe(400);
    expect((await send({ ...evt(), occurred_at: "yesterday" })).status).toBe(400);
    expect((await send({ ...evt(), data: {} })).status).toBe(400);
    expect(await prisma.webhookEvent.count()).toBe(0);
  });

  it("records unknown orders as FAILED (422) and allows re-delivery", async () => {
    const res = await send(evt({ event_id: "evt-unknown", order_id: "NC-9999" }));
    expect(res.status).toBe(422);
    expect((await prisma.webhookEvent.findUniqueOrThrow({ where: { id: "evt-unknown" } })).status).toBe("FAILED");
    const again = await send(evt({ event_id: "evt-unknown", order_id: "NC-9999" }));
    expect(again.body.status).toBe("FAILED"); // re-processed, not treated as a duplicate
  });

  it("ignores stale (out-of-order) events", async () => {
    await send(evt({ event_id: "e2", order_id: "NC-1004", occurred_at: "2026-11-22T12:00:00Z", status: "shipped" }));
    const stale = await send(evt({ event_id: "e1", order_id: "NC-1004", occurred_at: "2026-11-22T11:00:00Z", status: "pending" }));
    expect(stale.status).toBe(202);
    expect(stale.body.status).toBe("IGNORED");
    expect((await prisma.shipment.findUniqueOrThrow({ where: { orderId: "NC-1004" } })).status).toBe("shipped");
  });

  it("applies the documented example events to the local projection", async () => {
    await send({ event_id: "evt-002", type: "payment.failed", occurred_at: "2026-11-22T10:05:00Z", order_id: "NC-1007", data: { status: "failed" } });
    await send({ event_id: "evt-003", type: "order.cancelled", occurred_at: "2026-11-22T10:10:00Z", order_id: "NC-1004", data: { status: "cancelled" } });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: "NC-1004" } })).status).toBe("cancelled");
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId: "NC-1007" } })).statusSource).toBe("webhook");
  });
});

describe("workflow engine", () => {
  it("fires and records a SUCCEEDED run when conditions match (delayed + > ₹5,000)", async () => {
    await send(evt({ order_id: "NC-1016" })); // ₹7,000
    const runs = await prisma.workflowRun.findMany();
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("SUCCEEDED");
    const ticket = await prisma.supportTicket.findFirstOrThrow({ where: { orderId: "NC-1016" } });
    expect(ticket.upstreamId).toMatch(/^T-/);
    expect(ticket.workflowId).toBe("wf-delayed-high-value");
  });

  it("records a SKIPPED run when conditions do not match (evt-001: NC-1001 is only ₹1,375)", async () => {
    await send({ event_id: "evt-001", type: "shipment.updated", occurred_at: "2026-11-22T10:00:00Z", order_id: "NC-1001", data: { status: "delayed" } });
    const runs = await prisma.workflowRun.findMany();
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("SKIPPED");
    expect(JSON.stringify(runs[0].output)).toContain('"passed":false');
    expect(await prisma.supportTicket.count()).toBe(0);
  });

  it("records a FAILED run and an integration error when the external call fails", async () => {
    await setOutage("commerce", true);
    const res = await send(evt({ order_id: "NC-1016" }));
    expect(res.body.status).toBe("PROCESSED"); // the event itself was applied
    const run = await prisma.workflowRun.findFirstOrThrow();
    expect(run.status).toBe("FAILED");
    expect(run.error).toMatch(/External call failed/);
    expect(await prisma.integrationError.count({ where: { service: "commerce", operation: "POST /commerce/tickets" } })).toBe(1);
    expect(await prisma.supportTicket.count()).toBe(0);
  });

  it("does not open a second ticket while one from the same workflow is open", async () => {
    await send(evt({ event_id: "a", order_id: "NC-1016", occurred_at: "2026-11-22T10:00:00Z" }));
    await send(evt({ event_id: "b", order_id: "NC-1016", occurred_at: "2026-11-22T11:00:00Z" }));
    const runs = await prisma.workflowRun.findMany({ orderBy: { createdAt: "asc" } });
    expect(runs.map((r) => r.status)).toEqual(["SUCCEEDED", "SKIPPED"]);
    expect(await prisma.supportTicket.count()).toBe(1);
  });

  it("disabled workflows do not run", async () => {
    const res = await callRoute(patchWorkflow, { method: "PATCH", cookie: users.operator.cookie, params: { id: "wf-delayed-high-value" }, body: { enabled: false } });
    expect(res.status).toBe(200);
    expect(res.body.workflow.actionConfig).toEqual({ reason: "Delayed high-value order" }); // PATCH did not wipe config
    await send(evt({ order_id: "NC-1016" }));
    expect(await prisma.workflowRun.count()).toBe(0);
  });

  it("request_refund action creates a pending approval (same approval rule) with a configured amount", async () => {
    const created = await callRoute(createWorkflow, {
      method: "POST",
      cookie: users.operator.cookie,
      body: {
        name: "Cancelled → partial refund",
        trigger: "ORDER_CANCELLED",
        conditions: [{ field: "payment.status", op: "eq", value: "captured" }],
        action: "REQUEST_REFUND",
        actionConfig: { amountMinor: 10000, reason: "Goodwill" },
      },
    });
    expect(created.status).toBe(201);
    await send({ event_id: "evt-003", type: "order.cancelled", occurred_at: "2026-11-22T10:10:00Z", order_id: "NC-1004", data: { status: "cancelled" } });
    const approval = await prisma.approval.findFirstOrThrow({ where: { orderId: "NC-1004" } });
    expect(approval.status).toBe("PENDING");
    expect(approval.amountMinor).toBe(10000);
    expect(approval.requestedById).toBeNull();
    expect(approval.requestedVia).toBe(`workflow:${created.body.workflow.id}`);
    expect(await prisma.refund.count()).toBe(0);
    expect((await prisma.workflowRun.findFirstOrThrow()).status).toBe("SUCCEEDED");
  });

  it("request_refund on an ineligible order records a FAILED run", async () => {
    await callRoute(createWorkflow, {
      method: "POST",
      cookie: users.manager.cookie,
      body: { name: "Payment failed → refund", trigger: "PAYMENT_FAILED", conditions: [{ field: "order.amountMinor", op: "gt", value: 0 }], action: "REQUEST_REFUND" },
    });
    await send({ event_id: "evt-002", type: "payment.failed", occurred_at: "2026-11-22T10:05:00Z", order_id: "NC-1007", data: { status: "failed" } });
    const run = await prisma.workflowRun.findFirstOrThrow({ where: { workflow: { name: "Payment failed → refund" } } });
    expect(run.status).toBe("FAILED");
    expect(run.error).toMatch(/captured payment/);
  });

  it("validates workflow definitions and permissions", async () => {
    const base = { name: "x", trigger: "PAYMENT_FAILED", action: "CREATE_SUPPORT_TICKET" };
    expect((await callRoute(createWorkflow, { method: "POST", cookie: users.operator.cookie, body: { ...base, conditions: [] } })).status).toBe(400);
    expect((await callRoute(createWorkflow, { method: "POST", cookie: users.operator.cookie, body: { ...base, conditions: [{ field: "order.amountMinor", op: "gt", value: "big" }] } })).status).toBe(400);
    expect((await callRoute(createWorkflow, { method: "POST", cookie: users.viewer.cookie, body: { ...base, conditions: [{ field: "payment.status", op: "eq", value: "failed" }] } })).status).toBe(403);
  });

  it("evaluates operators correctly", () => {
    const snap = { order: { id: "x", status: "shipped", amountMinor: 500000, channel: "web" }, payment: { status: "captured", amountMinor: 500000 }, shipment: null };
    expect(evaluate([{ field: "order.amountMinor", op: "gt", value: 500000 }], snap).matched).toBe(false);
    expect(evaluate([{ field: "order.amountMinor", op: "gte", value: 500000 }], snap).matched).toBe(true);
    expect(evaluate([{ field: "order.amountMinor", op: "lt", value: 600000 }], snap).matched).toBe(true);
    expect(evaluate([{ field: "payment.status", op: "neq", value: "failed" }], snap).matched).toBe(true);
    expect(evaluate([{ field: "shipment.status", op: "eq", value: "delayed" }], snap).matched).toBe(false); // missing data never matches
  });
});
