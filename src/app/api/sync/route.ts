import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { runSync } from "@/lib/services/sync";
import { audit } from "@/lib/audit";

export const maxDuration = 60;

/** GET /api/sync — recent sync runs (any role). */
export const GET = route(async (req) => {
  await requireRole(req, PERMS.read);
  const runs = await prisma.syncRun.findMany({ orderBy: { startedAt: "desc" }, take: 20 });
  return { runs };
});

/** POST /api/sync — import + reconcile all three services (operator, manager). */
export const POST = route(async (req) => {
  const user = await requireRole(req, PERMS.initiate, { action: "sync.run", entityType: "sync", entityId: "all" });
  const run = await runSync(user.email);
  await audit({ actor: user, action: "sync.run", entityType: "sync", entityId: run.id, outcome: run.status === "FAILED" ? "FAILURE" : "SUCCESS", details: { status: run.status } });
  return { run };
});
