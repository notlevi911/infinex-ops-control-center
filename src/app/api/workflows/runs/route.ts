import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";

/** GET /api/workflows/runs?status=&workflowId= — execution history. */
export const GET = route(async (req) => {
  await requireRole(req, PERMS.read);
  const s = new URL(req.url).searchParams;
  const status = s.get("status");
  const runs = await prisma.workflowRun.findMany({
    where: {
      ...(status === "SUCCEEDED" || status === "FAILED" || status === "SKIPPED" ? { status } : {}),
      ...(s.get("workflowId") ? { workflowId: s.get("workflowId")! } : {}),
    },
    include: { workflow: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return { runs };
});
