import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { requestRefund, userActor } from "@/lib/services/orders";

const Body = z.object({
  amountMinor: z.number().int().positive().optional(), // omitted => full refundable amount
  reason: z.string().trim().min(1, "A reason is required").max(500),
});

/** POST /api/orders/:id/refund — creates a PENDING refund approval; never executes directly (operator, manager). */
export const POST = route(async (req, { params }) => {
  const { id } = await params;
  const user = await requireRole(req, PERMS.initiate, { action: "refund.request", entityType: "order", entityId: id });
  const body = await parseBody(req, Body);
  const approval = await requestRefund(userActor(user), { orderId: id, amountMinor: body.amountMinor, reason: body.reason });
  return NextResponse.json({ approval }, { status: 201 });
});
