import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/api";
import { prisma } from "@/lib/db";
import { PERMS, requireRole } from "@/lib/auth";
import { unauthorized } from "@/lib/errors";
import { processWebhook, WebhookSchema } from "@/lib/services/webhooks";

const STATUS_CODES = { PROCESSED: 200, DUPLICATE: 200, IGNORED: 202, FAILED: 422 } as const;

/**
 * POST /api/webhooks — upstream event receiver (system-to-system, no user session).
 * If WEBHOOK_SECRET is set, the x-webhook-secret header must match.
 */
export const POST = route(
  async (req) => {
    const secret = process.env.WEBHOOK_SECRET;
    if (secret && req.headers.get("x-webhook-secret") !== secret) throw unauthorized("Invalid webhook secret");
    const evt = await parseBody(req, WebhookSchema);
    const result = await processWebhook(evt);
    return NextResponse.json(result, { status: STATUS_CODES[result.status] });
  },
  { skipOriginCheck: true },
);

/** GET /api/webhooks — received events (any role). */
export const GET = route(async (req) => {
  await requireRole(req, PERMS.read);
  return { events: await prisma.webhookEvent.findMany({ orderBy: { receivedAt: "desc" }, take: 100 }) };
});
