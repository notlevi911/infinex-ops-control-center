import { z } from "zod";
import { Prisma, type WorkflowTrigger } from "@prisma/client";
import { prisma } from "../db";
import { audit } from "../audit";
import { fireTrigger } from "./workflows";

export const WebhookSchema = z.object({
  event_id: z.string().trim().min(1).max(200),
  type: z.string().min(1),
  occurred_at: z.iso.datetime({ offset: true }),
  order_id: z.string().trim().min(1),
  data: z.object({ status: z.string().trim().min(1) }).passthrough(),
});
export type WebhookPayload = z.infer<typeof WebhookSchema>;

const HANDLERS: Record<string, { entity: "order" | "payment" | "shipment"; trigger: WorkflowTrigger }> = {
  "shipment.updated": { entity: "shipment", trigger: "SHIPMENT_UPDATED" },
  "payment.failed": { entity: "payment", trigger: "PAYMENT_FAILED" },
  "order.cancelled": { entity: "order", trigger: "ORDER_CANCELLED" },
};

export type WebhookResult = {
  eventId: string;
  status: "PROCESSED" | "IGNORED" | "FAILED" | "DUPLICATE";
  message?: string;
  workflowRuns?: unknown[];
};

export async function processWebhook(evt: WebhookPayload): Promise<WebhookResult> {
  const occurredAt = new Date(evt.occurred_at);

  // 1. Claim the event id. The primary key makes this the idempotency check, safe under concurrency.
  try {
    await prisma.webhookEvent.create({
      data: { id: evt.event_id, type: evt.type, orderId: evt.order_id, occurredAt, payload: evt as Prisma.InputJsonValue },
    });
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    // Already seen. Only a previously FAILED event may be re-processed (e.g. order arrived after a sync).
    const reclaimed = await prisma.webhookEvent.updateMany({
      where: { id: evt.event_id, status: "FAILED" },
      data: { status: "PROCESSING", error: null, payload: evt as Prisma.InputJsonValue, receivedAt: new Date() },
    });
    if (reclaimed.count === 0) {
      const existing = await prisma.webhookEvent.findUnique({ where: { id: evt.event_id } });
      return { eventId: evt.event_id, status: "DUPLICATE", message: `Already received (status ${existing?.status})` };
    }
  }

  const finish = async (status: "PROCESSED" | "IGNORED" | "FAILED", message?: string) => {
    await prisma.webhookEvent.update({ where: { id: evt.event_id }, data: { status, error: message ?? null, processedAt: new Date() } });
    await audit({
      actor: "webhook",
      action: `webhook.${evt.type}`,
      entityType: "order",
      entityId: evt.order_id,
      outcome: status === "FAILED" ? "FAILURE" : "SUCCESS",
      details: { eventId: evt.event_id, status, message: message ?? null, data: evt.data as Prisma.InputJsonValue },
    });
  };

  const handler = HANDLERS[evt.type];
  if (!handler) {
    await finish("IGNORED", `Unsupported event type ${evt.type}`);
    return { eventId: evt.event_id, status: "IGNORED", message: `Unsupported event type ${evt.type}` };
  }

  // 2. Update the local projection.
  const order = await prisma.order.findUnique({ where: { id: evt.order_id }, include: { payment: true, shipment: true } });
  if (!order) {
    const msg = `Unknown order ${evt.order_id} (run a sync, then re-deliver)`;
    await finish("FAILED", msg);
    return { eventId: evt.event_id, status: "FAILED", message: msg };
  }
  const entity = handler.entity === "order" ? order : handler.entity === "payment" ? order.payment : order.shipment;
  if (!entity) {
    const msg = `Order ${evt.order_id} has no ${handler.entity} record`;
    await finish("FAILED", msg);
    return { eventId: evt.event_id, status: "FAILED", message: msg };
  }
  const upstreamTime = handler.entity === "shipment" ? order.shipment?.upstreamUpdatedAt : null;
  if ((entity.lastEventAt && occurredAt <= entity.lastEventAt) || (upstreamTime && occurredAt < upstreamTime)) {
    const msg = `Stale event: ${handler.entity} already has newer data`;
    await finish("IGNORED", msg);
    return { eventId: evt.event_id, status: "IGNORED", message: msg };
  }

  const data = { status: evt.data.status, statusSource: "webhook", statusChangedAt: occurredAt, lastEventAt: occurredAt };
  if (handler.entity === "order") await prisma.order.update({ where: { id: order.id }, data });
  else if (handler.entity === "payment") await prisma.payment.update({ where: { orderId: order.id }, data });
  else await prisma.shipment.update({ where: { orderId: order.id }, data });
  await finish("PROCESSED", `${handler.entity} status ${entity.status} -> ${evt.data.status}`);

  // 3. Fire workflows against the updated state. Failures are recorded as runs, not webhook failures.
  const workflowRuns = await fireTrigger(handler.trigger, order.id, { eventId: evt.event_id });
  return { eventId: evt.event_id, status: "PROCESSED", workflowRuns };
}
