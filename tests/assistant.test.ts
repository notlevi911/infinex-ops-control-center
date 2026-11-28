import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { parseIntent } from "@/lib/services/assistant";
import { callRoute, resetWorld } from "./helpers";
import { POST as assistant } from "@/app/api/assistant/route";

let users: Awaited<ReturnType<typeof resetWorld>>;
beforeEach(async () => {
  users = await resetWorld();
});
const ask = (cookie: string, message: string) => callRoute(assistant, { method: "POST", cookie, body: { message } });

describe("assistant", () => {
  it("parses the documented example requests", () => {
    expect(parseIntent("Show me all delayed shipments.")).toEqual({ kind: "delayed_shipments" });
    expect(parseIntent("Which refunds are waiting for approval?")).toEqual({ kind: "pending_refunds" });
    expect(parseIntent("Investigate order NC-1004.")).toEqual({ kind: "investigate", orderId: "NC-1004" });
    expect(parseIntent("Request a refund for order NC-1005.")).toMatchObject({ kind: "request_refund", orderId: "NC-1005" });
    expect(parseIntent("request a refund of ₹1,250.50 for nc-1002 because damaged")).toEqual({ kind: "request_refund", orderId: "NC-1002", amountMinor: 125050, reason: "damaged" });
  });

  it("answers from real data", async () => {
    const r = await ask(users.viewer.cookie, "show me all delayed shipments");
    expect(r.body.rows).toHaveLength(6);
    const inv = await ask(users.viewer.cookie, "investigate order NC-1007");
    expect(inv.body.text).toMatch(/payment failed/);
  });

  it("applies the same rules: NC-1005 (processing) cannot be refunded", async () => {
    const r = await ask(users.operator.cookie, "Request a refund for order NC-1005");
    expect(r.body.ok).toBe(false);
    expect(r.body.text).toMatch(/cancelled or delivered/);
    expect(await prisma.approval.count()).toBe(0);
  });

  it("refund requests go to the approval queue, and viewers are refused", async () => {
    const denied = await ask(users.viewer.cookie, "request a refund for NC-1002");
    expect(denied.body.ok).toBe(false);
    expect(denied.body.text).toMatch(/VIEWER/);
    const ok = await ask(users.operator.cookie, "request a refund for NC-1002");
    expect(ok.body.ok).toBe(true);
    const a = await prisma.approval.findFirstOrThrow();
    expect(a.status).toBe("PENDING");
    expect(a.requestedVia).toBe("assistant");
    expect(await prisma.refund.count()).toBe(0);
    const pending = await ask(users.viewer.cookie, "which refunds are waiting for approval?");
    expect(pending.body.rows).toHaveLength(1);
  });
});
