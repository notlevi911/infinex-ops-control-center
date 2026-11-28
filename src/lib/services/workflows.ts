import { z } from "zod";
import type { Prisma, Workflow, WorkflowTrigger } from "@prisma/client";
import { prisma } from "../db";
import { can, type SessionUser } from "../auth";
import { audit } from "../audit";
import { AppError, forbidden, notFound } from "../errors";
import { commerce } from "../integrations/services";
import { IntegrationError } from "../integrations/client";
import { requestRefund } from "./orders";

// ---------- Schema ----------

export const CONDITION_FIELDS = {
  "order.amountMinor": "number",
  "order.status": "string",
  "order.channel": "string",
  "payment.status": "string",
  "payment.amountMinor": "number",
  "shipment.status": "string",
} as const;
export type ConditionField = keyof typeof CONDITION_FIELDS;
export const OPERATORS = ["eq", "neq", "gt", "gte", "lt", "lte"] as const;

export const ConditionSchema = z
  .object({
    field: z.enum(Object.keys(CONDITION_FIELDS) as [ConditionField, ...ConditionField[]]),
    op: z.enum(OPERATORS),
    value: z.union([z.string().min(1), z.number()]),
  })
  .superRefine((c, ctx) => {
    const type = CONDITION_FIELDS[c.field];
    if (type === "number" && typeof c.value !== "number") ctx.addIssue({ code: "custom", message: `${c.field} needs a numeric value` });
    if (type === "string" && typeof c.value !== "string") ctx.addIssue({ code: "custom", message: `${c.field} needs a text value` });
    if (type === "string" && !["eq", "neq"].includes(c.op)) ctx.addIssue({ code: "custom", message: `${c.field} only supports eq / neq` });
  });
export type Condition = z.infer<typeof ConditionSchema>;

const WorkflowBase = z.object({
    name: z.string().trim().min(1).max(120),
    trigger: z.enum(["PAYMENT_FAILED", "SHIPMENT_UPDATED", "ORDER_CANCELLED"]),
    conditions: z.array(ConditionSchema).min(1, "A workflow needs at least one condition"),
    action: z.enum(["CREATE_SUPPORT_TICKET", "REQUEST_REFUND"]),
    actionConfig: z
      .object({
        reason: z.string().trim().max(500).optional(),
        amountMinor: z.number().int().positive().nullish(), // REQUEST_REFUND only; empty => full refundable amount
      })
      .default({}),
    enabled: z.boolean().default(true),
});
/** PATCH body: any subset of fields; the merged result is re-validated with WorkflowInput. */
// Built without .default()s: zod 4 applies defaults inside .partial(), which would wipe actionConfig on a PATCH.
export const WorkflowPatch = z.object({
  name: WorkflowBase.shape.name,
  trigger: WorkflowBase.shape.trigger,
  conditions: WorkflowBase.shape.conditions,
  action: WorkflowBase.shape.action,
  actionConfig: WorkflowBase.shape.actionConfig.removeDefault(),
  enabled: z.boolean(),
}).partial();
export const WorkflowInput = WorkflowBase.superRefine((w, ctx) => {
    if (w.action === "CREATE_SUPPORT_TICKET" && w.actionConfig.amountMinor) {
      ctx.addIssue({ code: "custom", path: ["actionConfig", "amountMinor"], message: "Amount only applies to refund actions" });
    }
  });
export type WorkflowInput = z.infer<typeof WorkflowInput>;

// ---------- CRUD ----------

function assertInitiate(user: SessionUser) {
  if (!can(user, "initiate")) throw forbidden(`Role ${user.role} cannot manage workflows`);
}

export async function createWorkflow(user: SessionUser, input: WorkflowInput) {
  assertInitiate(user);
  const wf = await prisma.workflow.create({
    data: { ...input, conditions: input.conditions as Prisma.InputJsonValue, actionConfig: input.actionConfig as Prisma.InputJsonValue, createdById: user.id },
  });
  await audit({ actor: user, action: "workflow.create", entityType: "workflow", entityId: wf.id, outcome: "SUCCESS", details: { name: wf.name } });
  return wf;
}

export async function updateWorkflow(user: SessionUser, id: string, input: Partial<WorkflowInput>) {
  assertInitiate(user);
  const existing = await prisma.workflow.findUnique({ where: { id } });
  if (!existing) throw notFound("Workflow not found");
  // Validate the merged result so a partial update can't produce an invalid workflow.
  const merged = WorkflowInput.parse({
    name: existing.name,
    trigger: existing.trigger,
    conditions: existing.conditions,
    action: existing.action,
    actionConfig: existing.actionConfig,
    enabled: existing.enabled,
    ...input,
  });
  const wf = await prisma.workflow.update({
    where: { id },
    data: { ...merged, conditions: merged.conditions as Prisma.InputJsonValue, actionConfig: merged.actionConfig as Prisma.InputJsonValue },
  });
  const action = input.enabled !== undefined && Object.keys(input).length === 1 ? (input.enabled ? "workflow.enable" : "workflow.disable") : "workflow.update";
  await audit({ actor: user, action, entityType: "workflow", entityId: id, outcome: "SUCCESS", details: { changes: Object.keys(input) } });
  return wf;
}

// ---------- Engine ----------

export type Snapshot = {
  order: { id: string; status: string; amountMinor: number; channel: string };
  payment: { status: string; amountMinor: number } | null;
  shipment: { status: string } | null;
};

export function readField(s: Snapshot, field: ConditionField): string | number | undefined {
  const [entity, key] = field.split(".") as ["order" | "payment" | "shipment", string];
  const obj = s[entity] as Record<string, unknown> | null;
  return (obj?.[key] as string | number | undefined) ?? undefined;
}

export function evaluate(conditions: Condition[], s: Snapshot) {
  const results = conditions.map((c) => {
    const actual = readField(s, c.field);
    let passed = false;
    if (actual !== undefined) {
      switch (c.op) {
        case "eq": passed = actual === c.value; break;
        case "neq": passed = actual !== c.value; break;
        case "gt": passed = typeof actual === "number" && actual > (c.value as number); break;
        case "gte": passed = typeof actual === "number" && actual >= (c.value as number); break;
        case "lt": passed = typeof actual === "number" && actual < (c.value as number); break;
        case "lte": passed = typeof actual === "number" && actual <= (c.value as number); break;
      }
    }
    return { ...c, actual: actual ?? null, passed };
  });
  return { matched: results.every((r) => r.passed), results };
}

async function snapshot(orderId: string): Promise<Snapshot | null> {
  const o = await prisma.order.findUnique({ where: { id: orderId }, include: { payment: true, shipment: true } });
  if (!o) return null;
  return {
    order: { id: o.id, status: o.status, amountMinor: o.amountMinor, channel: o.channel },
    payment: o.payment ? { status: o.payment.status, amountMinor: o.payment.amountMinor } : null,
    shipment: o.shipment ? { status: o.shipment.status } : null,
  };
}

/** Runs every enabled workflow for a trigger against current DB state. Never throws; every evaluation is recorded. */
export async function fireTrigger(trigger: WorkflowTrigger, orderId: string, ctx: { eventId?: string } = {}) {
  const workflows = await prisma.workflow.findMany({ where: { trigger, enabled: true }, orderBy: { createdAt: "asc" } });
  if (workflows.length === 0) return [];
  const snap = await snapshot(orderId);
  const runs = [];
  for (const wf of workflows) runs.push(await runOne(wf, trigger, orderId, snap, ctx.eventId));
  return runs;
}

async function runOne(wf: Workflow, trigger: WorkflowTrigger, orderId: string, snap: Snapshot | null, eventId?: string) {
  const record = (status: "SUCCEEDED" | "FAILED" | "SKIPPED", output: Prisma.InputJsonValue | undefined, error?: string) =>
    prisma.workflowRun.create({
      data: { workflowId: wf.id, trigger, orderId: snap ? orderId : null, eventId, status, input: (snap ?? { orderId }) as Prisma.InputJsonValue, output, error },
    });

  try {
    if (!snap) return await record("FAILED", undefined, `Order ${orderId} not found locally`);
    const parsed = z.array(ConditionSchema).safeParse(wf.conditions);
    if (!parsed.success) return await record("FAILED", undefined, "Workflow has invalid conditions");
    const evaluation = evaluate(parsed.data, snap);
    if (!evaluation.matched) return await record("SKIPPED", { conditions: evaluation.results });

    const config = (wf.actionConfig ?? {}) as { reason?: string; amountMinor?: number | null };
    if (wf.action === "CREATE_SUPPORT_TICKET") {
      const open = await prisma.supportTicket.findFirst({ where: { orderId, workflowId: wf.id, status: "open" } });
      if (open) return await record("SKIPPED", { conditions: evaluation.results, reason: `Open ticket ${open.upstreamId ?? open.id} already exists for this workflow` });
      const reason = config.reason?.trim() || `${wf.name} (order ${orderId})`;
      const t = await commerce.createTicket(orderId, reason, { orderId });
      const ticket = await prisma.supportTicket.create({ data: { upstreamId: t.id, orderId, reason: t.reason, status: t.status, source: "workflow", workflowId: wf.id } });
      await audit({ actor: "system", action: "ticket.create", entityType: "order", entityId: orderId, outcome: "SUCCESS", details: { ticketId: t.id, workflowId: wf.id } });
      return await record("SUCCEEDED", { conditions: evaluation.results, ticketId: ticket.id, upstreamTicketId: t.id });
    }

    const approval = await requestRefund(
      { kind: "system", label: `workflow:${wf.id}` },
      { orderId, amountMinor: config.amountMinor ?? null, reason: config.reason?.trim() || `Requested by workflow "${wf.name}"`, via: `workflow:${wf.id}` },
    );
    return await record("SUCCEEDED", { conditions: evaluation.results, approvalId: approval.id, amountMinor: approval.amountMinor });
  } catch (e) {
    const msg =
      e instanceof IntegrationError ? `External call failed (${e.operation}): ${e.message}` : e instanceof AppError ? e.message : (e as Error).message;
    try {
      return await record("FAILED", undefined, msg);
    } catch (inner) {
      console.error("Could not record workflow run", inner);
      return null;
    }
  }
}
