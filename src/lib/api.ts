import { NextResponse } from "next/server";
import { ZodError, type ZodType } from "zod";
import { AppError, badRequest, forbidden } from "./errors";

type Ctx = { params: Promise<Record<string, string>> };
type Handler = (req: Request, ctx: Ctx) => Promise<Response | unknown>;

/**
 * Wraps a route handler: maps AppError/ZodError to JSON responses, rejects cross-site mutating
 * requests (CSRF), and serializes plain return values as JSON.
 */
export function route(handler: Handler, opts: { skipOriginCheck?: boolean } = {}) {
  return async (req: Request, ctx: Ctx = { params: Promise.resolve({}) }) => {
    try {
      if (!opts.skipOriginCheck && req.method !== "GET" && req.method !== "HEAD") checkOrigin(req);
      const result = await handler(req, ctx);
      if (result instanceof Response) return result;
      return NextResponse.json(result ?? { ok: true });
    } catch (err) {
      return errorResponse(err);
    }
  };
}

export function errorResponse(err: unknown) {
  if (err instanceof AppError) {
    return NextResponse.json({ error: err.message, code: err.code, details: err.details }, { status: err.status });
  }
  if (err instanceof ZodError) {
    return NextResponse.json({ error: "Invalid request", code: "validation", details: err.issues }, { status: 400 });
  }
  console.error(err);
  return NextResponse.json({ error: "Internal server error", code: "internal" }, { status: 500 });
}

/** Same-origin check for cookie-authenticated mutations. Requests without an Origin header (curl, tests) pass. */
function checkOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) return;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    if (host && new URL(origin).host !== host) throw forbidden("Cross-origin request rejected");
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw forbidden("Invalid origin");
  }
}

export async function parseBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    const text = await req.text();
    raw = text ? JSON.parse(text) : {};
  } catch {
    throw badRequest("Body must be valid JSON");
  }
  return schema.parse(raw);
}
