import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { listApprovals } from "@/lib/services/queries";

/** GET /api/approvals?status=PENDING|APPROVED|REJECTED */
export const GET = route(async (req) => {
  await requireRole(req, PERMS.read);
  const status = new URL(req.url).searchParams.get("status");
  const valid = status === "PENDING" || status === "APPROVED" || status === "REJECTED" ? status : undefined;
  return { approvals: await listApprovals(valid) };
});
