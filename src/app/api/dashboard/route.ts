import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { dashboard } from "@/lib/services/queries";

/** GET /api/dashboard — all dashboard metrics, computed from the DB. */
export const GET = route(async (req) => {
  await requireRole(req, PERMS.read);
  return dashboard();
});
