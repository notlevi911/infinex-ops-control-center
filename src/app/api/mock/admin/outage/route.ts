import { z } from "zod";
import { route, parseBody } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { getOutages, MOCK_SERVICES, setOutage } from "@/lib/mock/store";

const Body = z.object({ service: z.enum(MOCK_SERVICES), down: z.boolean() });

/** GET /api/mock/admin/outage — simulated outages on the ported mock. */
export const GET = route(async (req) => {
  await requireRole(req, PERMS.read);
  return { outages: await getOutages() };
});

/** POST /api/mock/admin/outage { service, down } — simulate a service outage (manager; demo tool). */
export const POST = route(async (req) => {
  const user = await requireRole(req, PERMS.admin, { action: "mock.outage", entityType: "mock", entityId: "outage" });
  const { service, down } = await parseBody(req, Body);
  await setOutage(service, down);
  await audit({ actor: user, action: "mock.outage", entityType: "mock", entityId: service, outcome: "SUCCESS", details: { down } });
  return { outages: await getOutages() };
});
