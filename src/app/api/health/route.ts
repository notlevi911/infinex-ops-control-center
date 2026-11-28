import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { transportName } from "@/lib/integrations/client";

/** GET /api/health — last known status of each external service. */
export const GET = route(async (req) => {
  await requireRole(req, PERMS.read);
  const [services, lastSync] = await Promise.all([
    prisma.serviceHealth.findMany({ orderBy: { service: "asc" } }),
    prisma.syncRun.findFirst({ where: { finishedAt: { not: null } }, orderBy: { startedAt: "desc" } }),
  ]);
  return { transport: transportName(), services, lastSync };
});
