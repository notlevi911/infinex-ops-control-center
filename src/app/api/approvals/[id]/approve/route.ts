import { z } from "zod";
import { route, parseBody } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { approve } from "@/lib/services/approvals";

const Body = z.object({ note: z.string().trim().max(500).optional() });

/** POST /api/approvals/:id/approve — approve and execute the refund via Payment API (manager). */
export const POST = route(async (req, { params }) => {
  const { id } = await params;
  const user = await requireRole(req, PERMS.approve, { action: "approval.approve", entityType: "approval", entityId: id });
  const { note } = await parseBody(req, Body);
  return { approval: await approve(user, id, note) };
});
