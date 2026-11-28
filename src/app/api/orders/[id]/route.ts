import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { orderDetail } from "@/lib/services/queries";

/** GET /api/orders/:id — order with customer, payment, shipment, refunds, approvals, timeline, audit. */
export const GET = route(async (req, { params }) => {
  await requireRole(req, PERMS.read);
  const { id } = await params;
  return orderDetail(id);
});
