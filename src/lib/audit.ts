import type { AuditOutcome, Prisma } from "@prisma/client";
import { prisma } from "./db";

type Actor = { id: string; email: string } | "system" | "webhook";

export async function audit(entry: {
  actor: Actor;
  action: string;
  entityType: string;
  entityId: string;
  outcome: AuditOutcome;
  details?: Prisma.InputJsonValue;
  tx?: Prisma.TransactionClient;
}) {
  const db = entry.tx ?? prisma;
  const actor = entry.actor;
  return db.auditLog.create({
    data: {
      actorId: typeof actor === "string" ? null : actor.id,
      actorLabel: typeof actor === "string" ? actor : actor.email,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      outcome: entry.outcome,
      details: entry.details,
    },
  });
}
