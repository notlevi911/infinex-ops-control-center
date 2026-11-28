/* Idempotent seed: demo users, example workflows, ported-mock state, then an initial sync. */
import { PrismaClient, type Prisma, type Role } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

const USERS: { email: string; name: string; role: Role }[] = [
  { email: "operator@nova.test", name: "Olivia Operator", role: "OPERATOR" },
  { email: "manager@nova.test", name: "Manish Manager", role: "MANAGER" },
  { email: "viewer@nova.test", name: "Vera Viewer", role: "VIEWER" },
];

const WORKFLOWS: Prisma.WorkflowCreateInput[] = [
  {
    id: "wf-delayed-high-value",
    name: "Delayed high-value shipment → support ticket",
    trigger: "SHIPMENT_UPDATED",
    conditions: [
      { field: "shipment.status", op: "eq", value: "delayed" },
      { field: "order.amountMinor", op: "gt", value: 500000 }, // ₹5,000
    ],
    action: "CREATE_SUPPORT_TICKET",
    actionConfig: { reason: "Shipment delayed on an order above ₹5,000 — contact customer" },
    enabled: true,
  },
  {
    id: "wf-payment-failed-ticket",
    name: "Payment failed → support ticket",
    trigger: "PAYMENT_FAILED",
    conditions: [{ field: "payment.status", op: "eq", value: "failed" }],
    action: "CREATE_SUPPORT_TICKET",
    actionConfig: { reason: "Payment failed — follow up with customer" },
    enabled: true,
  },
  {
    id: "wf-cancelled-refund",
    name: "Cancelled order with captured payment → request full refund",
    trigger: "ORDER_CANCELLED",
    conditions: [{ field: "payment.status", op: "eq", value: "captured" }],
    action: "REQUEST_REFUND",
    actionConfig: { reason: "Automatic refund request for cancelled order" }, // no amount => full refundable amount
    enabled: true,
  },
];

async function main() {
  const passwordHash = await bcrypt.hash("demo1234", 10);
  for (const u of USERS) {
    await prisma.user.upsert({ where: { email: u.email }, update: { name: u.name, role: u.role }, create: { ...u, passwordHash } });
  }
  for (const w of WORKFLOWS) {
    await prisma.workflow.upsert({ where: { id: w.id! }, update: {}, create: w });
  }
  console.log(`Seeded ${USERS.length} users and ${WORKFLOWS.length} workflows`);

  const { resetMockState } = await import("../src/lib/mock/store");
  await resetMockState();
  console.log("Reset ported mock state from attachments/business_data.json");

  const { runSync } = await import("../src/lib/services/sync");
  const run = await runSync("seed");
  console.log(`Initial sync: ${run.status}`, run.stats);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
