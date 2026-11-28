import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { probeHealth } from "@/lib/services/sync";

/** POST /api/health/check — actively probe each service now. */
export const POST = route(async (req) => {
  await requireRole(req, PERMS.read);
  return probeHealth();
});
