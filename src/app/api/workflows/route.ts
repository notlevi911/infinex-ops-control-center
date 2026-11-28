import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { createWorkflow, WorkflowInput } from "@/lib/services/workflows";

/** GET /api/workflows */
export const GET = route(async (req) => {
  await requireRole(req, PERMS.read);
  const workflows = await prisma.workflow.findMany({ orderBy: { createdAt: "asc" }, include: { _count: { select: { runs: true } } } });
  return { workflows };
});

/** POST /api/workflows (operator, manager) */
export const POST = route(async (req) => {
  const user = await requireRole(req, PERMS.initiate, { action: "workflow.create", entityType: "workflow", entityId: "new" });
  const input = await parseBody(req, WorkflowInput);
  return NextResponse.json({ workflow: await createWorkflow(user, input) }, { status: 201 });
});
