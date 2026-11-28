import { z } from "zod";
import { route, parseBody } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { cancelOrder, userActor } from "@/lib/services/orders";

const Body = z.object({ reason: z.string().trim().max(500).optional() });

/** POST /api/orders/:id/cancel — cancels via Commerce API (operator, manager). */
export const POST = route(async (req, { params }) => {
  const { id } = await params;
  const user = await requireRole(req, PERMS.initiate, { action: "order.cancel", entityType: "order", entityId: id });
  const { reason } = await parseBody(req, Body);
  return cancelOrder(userActor(user), id, reason);
});
