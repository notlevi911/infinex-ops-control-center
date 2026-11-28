import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";

/** GET /api/audit?entityType=&entityId=&action=&page= */
export const GET = route(async (req) => {
  await requireRole(req, PERMS.read);
  const s = new URL(req.url).searchParams;
  const page = Math.max(1, Number(s.get("page") ?? 1) || 1);
  const where = {
    ...(s.get("entityType") ? { entityType: s.get("entityType")! } : {}),
    ...(s.get("entityId") ? { entityId: s.get("entityId")! } : {}),
    ...(s.get("action") ? { action: { startsWith: s.get("action")! } } : {}),
  };
  const [total, items] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * 50, take: 50 }),
  ]);
  return { items, total, page, pageSize: 50 };
});
