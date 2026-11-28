import { execSync } from "node:child_process";
import type { Role } from "@prisma/client";
import { prisma } from "@/lib/db";
import { createSession, hashPassword } from "@/lib/auth";
import { resetMockState } from "@/lib/mock/store";
import { runSync } from "@/lib/services/sync";

let migrated = false;

/** Fresh DB: migrate once per process, truncate all tables, reset mock state, create users, import data. */
export async function resetWorld(opts: { sync?: boolean; workflows?: boolean } = {}) {
  if (!migrated) {
    execSync("npx prisma migrate deploy", { env: process.env, stdio: "ignore" });
    migrated = true;
  }
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} CASCADE`);
  await resetMockState();
  const pw = await hashPassword("demo1234");
  const users = {} as Record<"operator" | "manager" | "manager2" | "viewer", { id: string; email: string; role: Role; cookie: string }>;
  for (const [key, role] of [["operator", "OPERATOR"], ["manager", "MANAGER"], ["manager2", "MANAGER"], ["viewer", "VIEWER"]] as const) {
    const u = await prisma.user.create({ data: { email: `${key}@nova.test`, name: key, role, passwordHash: pw } });
    const { token } = await createSession(u.id);
    users[key] = { id: u.id, email: u.email, role, cookie: `nova_session=${token}` };
  }
  if (opts.workflows) await seedExampleWorkflows();
  if (opts.sync !== false) await runSync("test");
  return users;
}

export async function seedExampleWorkflows() {
  await prisma.workflow.create({
    data: {
      id: "wf-delayed-high-value",
      name: "Delayed high-value shipment → support ticket",
      trigger: "SHIPMENT_UPDATED",
      conditions: [
        { field: "shipment.status", op: "eq", value: "delayed" },
        { field: "order.amountMinor", op: "gt", value: 500000 },
      ],
      action: "CREATE_SUPPORT_TICKET",
      actionConfig: { reason: "Delayed high-value order" },
    },
  });
}

type Ctx = { params: Promise<Record<string, string>> };
type Handler = (req: Request, ctx: Ctx) => Promise<Response>;

/** Invoke a Next.js route handler directly, like the framework would. */
export async function callRoute(handler: unknown, opts: { method?: string; url?: string; cookie?: string; body?: unknown; params?: Record<string, string>; headers?: Record<string, string> } = {}) {
  const req = new Request(opts.url ?? "http://localhost/api/test", {
    method: opts.method ?? "GET",
    headers: { "content-type": "application/json", ...(opts.cookie ? { cookie: opts.cookie } : {}), ...(opts.headers ?? {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const res = await (handler as Handler)(req, { params: Promise.resolve(opts.params ?? {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
