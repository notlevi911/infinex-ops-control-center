import { z } from "zod";
import { route, parseBody } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";
import { ask } from "@/lib/services/assistant";

const Body = z.object({ message: z.string().trim().min(1).max(500) });

/**
 * POST /api/assistant { message } — any role may ask; actions inside (refund, cancel) run through the
 * same services and permission checks, so a viewer asking for a refund is refused.
 */
export const POST = route(async (req) => {
  const user = await requireRole(req, PERMS.read);
  const { message } = await parseBody(req, Body);
  return ask(user, message);
});
