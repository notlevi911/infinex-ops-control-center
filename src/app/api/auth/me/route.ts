import { route } from "@/lib/api";
import { PERMS, requireRole } from "@/lib/auth";

export const GET = route(async (req) => ({ user: await requireRole(req, PERMS.read) }));
