import { z } from "zod";
import { route, parseBody } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { reject } from "@/lib/services/approvals";

const Body = z.object({ note: z.string().trim().min(1, "A note is required when rejecting").max(500) });

/** POST /api/approvals/:id/reject (manager). */
export const POST = route(async (req, { params }) => {
  const { id } = await params;
  const user = await requireRole(req, PERMS.approve, { action: "approval.reject", entityType: "approval", entityId: id });
  const { note } = await parseBody(req, Body);
  return { approval: await reject(user, id, note) };
});
