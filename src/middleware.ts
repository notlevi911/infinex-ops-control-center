import { NextResponse, type NextRequest } from "next/server";

// Cheap edge check only: pages without a session cookie go to /login.
// Real authentication + role checks happen inside every API handler and server page.
export function middleware(req: NextRequest) {
  if (!req.cookies.get("nova_session")) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!api|login|_next|favicon.ico).*)"] };
