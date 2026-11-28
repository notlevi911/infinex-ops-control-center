import { NextResponse } from "next/server";
import { handleMock } from "@/lib/mock/store";

/**
 * Ported NovaCommerce sandbox, same contract as attachments/mock_services.py:
 *   /api/mock/commerce/orders  ==  http://127.0.0.1:8765/commerce/orders
 * Unauthenticated on purpose: it stands in for the vendor's API, not for our app.
 */
async function handle(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  let body: unknown;
  if (req.method === "POST") {
    try {
      const text = await req.text();
      body = text ? JSON.parse(text) : {};
    } catch {
      return NextResponse.json({ error: "invalid JSON object" }, { status: 400 });
    }
  }
  const res = await handleMock(req.method, "/" + path.join("/"), body);
  return NextResponse.json(res.body, { status: res.status });
}

export const GET = handle;
export const POST = handle;
