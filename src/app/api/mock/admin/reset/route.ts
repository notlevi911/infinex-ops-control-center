import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { resetMockState } from "@/lib/mock/store";

/** POST /api/mock/admin/reset — reset ported mock state to business_data.json (manager; demo tool). */
export const POST = route(async (req) => {
  const user = await requireRole(req, PERMS.admin, { action: "mock.reset", entityType: "mock", entityId: "all" });
  await resetMockState();
  await audit({ actor: user, action: "mock.reset", entityType: "mock", entityId: "all", outcome: "SUCCESS" });
  return { ok: true };
});
