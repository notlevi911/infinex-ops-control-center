import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { retryExecution } from "@/lib/services/approvals";

/** POST /api/approvals/:id/retry — re-execute an approved refund whose execution failed (manager). */
export const POST = route(async (req, { params }) => {
  const { id } = await params;
  const user = await requireRole(req, PERMS.approve, { action: "refund.retry", entityType: "approval", entityId: id });
  return { approval: await retryExecution(user, id) };
});
