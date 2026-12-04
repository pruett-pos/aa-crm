import { takeHandoff } from "@/lib/companycam/handoff.ts";

// Public on purpose: CompanyCam downloads the photo from here. The gate is a 256-bit one-time token (takeHandoff)
// that expires after five minutes. Unknown, used and expired tokens all get the same 404.
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const hit = token.length >= 40 && token.length <= 64 ? takeHandoff(token) : null;
  if (!hit) return new Response("Not found", { status: 404 });
  return new Response(hit.bytes as BodyInit, { headers: { "content-type": hit.type, "cache-control": "no-store" } });
}
