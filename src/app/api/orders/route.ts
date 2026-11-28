import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { listOrders } from "@/lib/services/queries";

/** GET /api/orders?q=&status=&paymentStatus=&shipmentStatus=&page=&pageSize= */
export const GET = route(async (req) => {
  await requireRole(req, PERMS.read);
  const s = new URL(req.url).searchParams;
  return listOrders({
    q: s.get("q") ?? undefined,
    status: s.get("status") || undefined,
    paymentStatus: s.get("paymentStatus") || undefined,
    shipmentStatus: s.get("shipmentStatus") || undefined,
    page: Number(s.get("page") ?? 1) || 1,
    pageSize: Number(s.get("pageSize") ?? 20) || 20,
  });
});
