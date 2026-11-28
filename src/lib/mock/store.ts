/**
 * TypeScript port of attachments/mock_services.py with the same routes, rules and quirks
 * (NC-1012 shipping lookup -> 503, NC-1010 refund -> status "failed").
 * State lives in Postgres (MockRecord rows) instead of process memory so it is stable across
 * serverless instances. A global advisory lock emulates the Python service's RLock.
 * Extra (not in the Python mock): per-service outage flags so "service down" can be demoed in prod.
 */
import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import DATA from "../../../attachments/business_data.json";

type Rec = Record<string, unknown> & { id: string };
type Tx = Prisma.TransactionClient;
export type MockResponse = { status: number; body: unknown };
export const MOCK_SERVICES = ["commerce", "payments", "shipping"] as const;
export type MockService = (typeof MOCK_SERVICES)[number];

const LOCK_KEY = 876543210;

export async function resetMockState() {
  await prisma.$transaction(async (tx) => {
    await tx.mockRecord.deleteMany();
    await tx.mockFlag.deleteMany();
    const rows = [
      ...DATA.orders.map((o) => ({ collection: "orders", key: o.id, data: o })),
      ...DATA.payments.map((p) => ({ collection: "payments", key: p.order_id, data: p })),
      ...DATA.shipments.map((s) => ({ collection: "shipments", key: s.order_id, data: s })),
    ];
    await tx.mockRecord.createMany({ data: rows });
  });
}

export async function setOutage(service: MockService, down: boolean) {
  const key = `outage:${service}`;
  if (down) await prisma.mockFlag.upsert({ where: { key }, update: { value: "1" }, create: { key, value: "1" } });
  else await prisma.mockFlag.deleteMany({ where: { key } });
}

export async function getOutages(): Promise<Record<MockService, boolean>> {
  const flags = await prisma.mockFlag.findMany({ where: { key: { startsWith: "outage:" } } });
  const down = new Set(flags.map((f) => f.key.slice("outage:".length)));
  return { commerce: down.has("commerce"), payments: down.has("payments"), shipping: down.has("shipping") };
}

const reply = (status: number, body: unknown): MockResponse => ({ status, body });

async function all(tx: Tx, collection: string): Promise<Rec[]> {
  const rows = await tx.mockRecord.findMany({ where: { collection }, orderBy: { createdAt: "asc" } });
  return rows.map((r) => r.data as Rec).sort((a, b) => (collection === "refunds" || collection === "tickets" ? 0 : a.id.localeCompare(b.id)));
}
async function get(tx: Tx, collection: string, key: string): Promise<Rec | null> {
  const row = await tx.mockRecord.findUnique({ where: { collection_key: { collection, key } } });
  return (row?.data as Rec) ?? null;
}
async function put(tx: Tx, collection: string, key: string, data: Rec) {
  await tx.mockRecord.upsert({
    where: { collection_key: { collection, key } },
    update: { data: data as Prisma.InputJsonValue },
    create: { collection, key, data: data as Prisma.InputJsonValue },
  });
}

function serviceOf(path: string): MockService | null {
  const seg = path.split("/")[1];
  return (MOCK_SERVICES as readonly string[]).includes(seg) ? (seg as MockService) : null;
}

export async function handleMock(method: string, path: string, body?: unknown): Promise<MockResponse> {
  const service = serviceOf(path);
  if (service && (await getOutages())[service]) return reply(503, { error: `${service} service unavailable` });

  if (method === "GET") return handleGet(path);
  if (method === "POST") {
    if (body === undefined || body === null) body = {};
    if (typeof body !== "object" || Array.isArray(body)) return reply(400, { error: "invalid JSON object" });
    return handlePost(path, body as Record<string, unknown>);
  }
  return reply(404, { error: "unknown endpoint" });
}

async function handleGet(path: string): Promise<MockResponse> {
  if (path === "/health") return reply(200, { ok: true });
  return prisma.$transaction(async (tx) => {
    const collections: Record<string, () => Promise<unknown>> = {
      "/commerce/orders": () => all(tx, "orders"),
      "/commerce/customers": async () => DATA.customers,
      "/payments/transactions": () => all(tx, "payments"),
      "/shipping/shipments": () => all(tx, "shipments"),
      "/payments/refunds": () => all(tx, "refunds"),
      "/commerce/tickets": () => all(tx, "tickets"),
    };
    if (collections[path]) return reply(200, await collections[path]());
    const prefixes: [string, string][] = [
      ["/commerce/orders/", "orders"],
      ["/payments/transactions/", "payments"],
      ["/shipping/shipments/", "shipments"],
      ["/payments/refunds/", "refunds"],
    ];
    for (const [prefix, collection] of prefixes) {
      if (path.startsWith(prefix)) {
        const key = path.slice(prefix.length);
        const row = await get(tx, collection, key);
        if (!row) return reply(404, { error: "not found" });
        if (prefix === "/shipping/shipments/" && key === "NC-1012") return reply(503, { error: "carrier temporarily unavailable" });
        return reply(200, row);
      }
    }
    return reply(404, { error: "unknown endpoint" });
  });
}

async function handlePost(path: string, body: Record<string, unknown>): Promise<MockResponse> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_KEY})`;

    const m = /^\/commerce\/orders\/([^/]+)\/cancel$/.exec(path);
    if (m) {
      const o = await get(tx, "orders", m[1]);
      const s = await get(tx, "shipments", m[1]);
      if (!o) return reply(404, { error: "unknown order" });
      if (["shipped", "delivered"].includes(o.status as string) || (s && ["shipped", "delayed", "delivered"].includes(s.status as string))) {
        return reply(409, { error: "already shipped" });
      }
      o.status = "cancelled";
      await put(tx, "orders", o.id, o);
      return reply(200, o);
    }

    if (path === "/payments/refunds") {
      const oid = body.order_id as string;
      const pay = typeof oid === "string" ? await get(tx, "payments", oid) : null;
      const order = typeof oid === "string" ? await get(tx, "orders", oid) : null;
      const amount = body.amount_minor;
      if (!pay || !order) return reply(404, { error: "unknown order" });
      if (pay.status !== "captured" || !["cancelled", "delivered"].includes(order.status as string)) return reply(409, { error: "ineligible refund" });
      if (typeof amount !== "number" || !Number.isInteger(amount) || !(amount > 0 && amount <= (pay.amount_minor as number))) {
        return reply(400, { error: "invalid amount" });
      }
      const existing = (await all(tx, "refunds")).filter((r) => r.order_id === oid && r.status !== "failed");
      if (existing.reduce((s, r) => s + (r.amount_minor as number), 0) + amount > (pay.amount_minor as number)) {
        return reply(409, { error: "refund exceeds captured amount" });
      }
      const rid = "R-" + randomBytes(5).toString("hex");
      const r = { id: rid, order_id: oid, amount_minor: amount, currency: "INR", status: oid === "NC-1010" ? "failed" : "succeeded" };
      await put(tx, "refunds", rid, r);
      return reply(201, r);
    }

    if (path === "/commerce/tickets") {
      const oid = body.order_id;
      const order = typeof oid === "string" ? await get(tx, "orders", oid) : null;
      if (!order || typeof body.reason !== "string" || !body.reason.trim()) return reply(400, { error: "order_id and reason required" });
      const tid = "T-" + randomBytes(5).toString("hex");
      const t = { id: tid, order_id: oid, reason: body.reason, status: "open" };
      await put(tx, "tickets", tid, t);
      return reply(201, t);
    }

    return reply(404, { error: "unknown endpoint" });
  });
}
