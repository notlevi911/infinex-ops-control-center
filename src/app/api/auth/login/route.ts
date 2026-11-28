import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/api";
import { prisma } from "@/lib/db";
import { createSession, SESSION_COOKIE, verifyPassword } from "@/lib/auth";
import { unauthorized } from "@/lib/errors";
import { audit } from "@/lib/audit";

const Body = z.object({ email: z.string().email(), password: z.string().min(1) });

export const POST = route(async (req) => {
  const { email, password } = await parseBody(req, Body);
  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    await audit({ actor: "system", action: "auth.login", entityType: "user", entityId: email, outcome: "FAILURE" });
    throw unauthorized("Invalid email or password");
  }
  const { token, expiresAt } = await createSession(user.id);
  await audit({ actor: user, action: "auth.login", entityType: "user", entityId: user.id, outcome: "SUCCESS" });
  const res = NextResponse.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role } });
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });
  return res;
});
