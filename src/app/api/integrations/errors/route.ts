import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";

/** GET /api/integrations/errors?service=&page= — failed external calls. */
export const GET = route(async (req) => {
  await requireRole(req, PERMS.read);
  const url = new URL(req.url);
  const service = url.searchParams.get("service") || undefined;
  const page = Math.max(1, Number(url.searchParams.get("page") ?? 1) || 1);
  const where = service ? { service } : {};
  const [total, items] = await Promise.all([
    prisma.integrationError.count({ where }),
    prisma.integrationError.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * 50, take: 50 }),
  ]);
  return { items, total, page, pageSize: 50 };
});
