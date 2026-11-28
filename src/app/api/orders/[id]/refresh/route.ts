import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { refreshOrder } from "@/lib/services/sync";

/** POST /api/orders/:id/refresh — re-fetch this order from all three services (operator, manager). */
export const POST = route(async (req, { params }) => {
  const { id } = await params;
  await requireRole(req, PERMS.initiate, { action: "order.refresh", entityType: "order", entityId: id });
  return refreshOrder(id);
});
