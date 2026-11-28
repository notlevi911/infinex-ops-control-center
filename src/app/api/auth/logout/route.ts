import { NextResponse } from "next/server";
import { route } from "@/lib/api";
import { destroySession, SESSION_COOKIE, tokenFromRequest } from "@/lib/auth";

export const POST = route(async (req) => {
  await destroySession(tokenFromRequest(req));
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SESSION_COOKIE);
  return res;
});
