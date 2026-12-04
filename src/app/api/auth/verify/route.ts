import { cookies } from "next/headers";
import { z } from "zod";
import { redeemLoginToken } from "@/lib/auth/core.ts";
import { getStore, SESSION_COOKIE } from "@/lib/auth/index.ts";
import { sessionCookieOptions } from "@/lib/auth/cookie.ts";
import { recordAudit } from "@/lib/audit/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";

const Body = z.object({ token: z.string().min(20).max(200) });

// Public route (sign-in). POST, not GET, so email link scanners can't use up the one-time token.
export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (!allow(`verify:${ip}`, 30, 15 * 60 * 1000)) {
    return Response.json({ error: "rate_limited" }, { status: 429 });
  }
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_link" }, { status: 400 });

  const result = await redeemLoginToken(getStore(), parsed.data.token);
  if (!result) return Response.json({ error: "invalid_link" }, { status: 400 });

  (await cookies()).set(SESSION_COOKIE, result.sessionToken, sessionCookieOptions(result.expiresAt));
  await recordAudit({ id: result.user.id, email: result.user.email }, { action: "auth.login_link", entityType: "user", entityId: result.user.id, summary: `${result.user.fullName} signed in with an email link` });
  return Response.json({ ok: true });
}
