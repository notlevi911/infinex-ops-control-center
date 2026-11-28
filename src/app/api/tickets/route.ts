import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";

/** GET /api/tickets */
export const GET = route(async (req) => {
  await requireRole(req, PERMS.read);
  return { tickets: await prisma.supportTicket.findMany({ orderBy: { createdAt: "desc" }, take: 200 }) };
});
