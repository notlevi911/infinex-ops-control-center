import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { Role, User } from "@prisma/client";
import { prisma } from "./db";
import { forbidden, unauthorized } from "./errors";
import { audit } from "./audit";

export const SESSION_COOKIE = "nova_session";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

export type SessionUser = Pick<User, "id" | "email" | "name" | "role">;

/** Central permission matrix. Every API handler checks one of these. */
export const PERMS = {
  read: ["VIEWER", "OPERATOR", "MANAGER"],
  initiate: ["OPERATOR", "MANAGER"], // cancel, request refund, sync, create tickets, manage workflows
  approve: ["MANAGER"], // approve / reject refund requests
  admin: ["MANAGER"], // outage toggles on the ported mocks
} as const satisfies Record<string, readonly Role[]>;

export const hashPassword = (pw: string) => bcrypt.hash(pw, 10);
export const verifyPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash);
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function createSession(userId: string) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await prisma.session.create({ data: { id: hashToken(token), userId, expiresAt } });
  return { token, expiresAt };
}

export async function destroySession(token: string | undefined) {
  if (!token) return;
  await prisma.session.deleteMany({ where: { id: hashToken(token) } });
}

export async function userFromToken(token: string | undefined | null): Promise<SessionUser | null> {
  if (!token) return null;
  const session = await prisma.session.findUnique({
    where: { id: hashToken(token) },
    include: { user: { select: { id: true, email: true, name: true, role: true } } },
  });
  if (!session || session.expiresAt < new Date()) return null;
  return session.user;
}

export function tokenFromRequest(req: Request): string | undefined {
  const header = req.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === SESSION_COOKIE) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

/**
 * Backend authorization guard. Throws 401 if not logged in, 403 if the role is not allowed.
 * When `action` is given, denied attempts are written to the audit log.
 */
export async function requireRole(
  req: Request,
  roles: readonly Role[],
  action?: { action: string; entityType: string; entityId: string },
): Promise<SessionUser> {
  const user = await userFromToken(tokenFromRequest(req));
  if (!user) throw unauthorized();
  if (!roles.includes(user.role)) {
    if (action) {
      await audit({ actor: user, ...action, outcome: "DENIED", details: { role: user.role, required: roles } });
    }
    throw forbidden(`Role ${user.role} cannot perform this action`);
  }
  return user;
}

export function can(user: SessionUser | null, perm: keyof typeof PERMS) {
  return !!user && (PERMS[perm] as readonly Role[]).includes(user.role);
}
