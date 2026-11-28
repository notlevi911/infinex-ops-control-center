import { route, parseBody } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { notFound } from "@/lib/errors";
import { updateWorkflow, WorkflowPatch } from "@/lib/services/workflows";

/** GET /api/workflows/:id — workflow with its recent runs. */
export const GET = route(async (req, { params }) => {
  await requireRole(req, PERMS.read);
  const { id } = await params;
  const workflow = await prisma.workflow.findUnique({ where: { id }, include: { runs: { orderBy: { createdAt: "desc" }, take: 50 } } });
  if (!workflow) throw notFound("Workflow not found");
  return { workflow };
});

/** PATCH /api/workflows/:id — partial update, e.g. { "enabled": false } (operator, manager). */
export const PATCH = route(async (req, { params }) => {
  const { id } = await params;
  const user = await requireRole(req, PERMS.initiate, { action: "workflow.update", entityType: "workflow", entityId: id });
  const input = await parseBody(req, WorkflowPatch);
  return { workflow: await updateWorkflow(user, id, input) };
});
