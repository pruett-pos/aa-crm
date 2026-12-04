import { NextResponse } from "next/server";
import { allowPersistent } from "@/lib/auth/rate-limit-db.ts";
import { getRateLimitStore } from "@/lib/auth/rate-limit-store.ts";
import { newStartValues, packCookie } from "@/lib/auth/google.ts";
import { googleAuthorizeUrl, googleOAuthFromEnv } from "@/integrations/google/oauth.ts";
import { publicUrl } from "@/lib/public-url.ts";

// Public route (sign-in). Starts the trip to Google. state, nonce and the PKCE verifier are kept in a short-lived HttpOnly
// cookie and checked on the way back, so only the browser that started the trip can finish it.
export async function GET(req: Request) {
  const cfg = googleOAuthFromEnv(publicUrl("/api/auth/google/callback", req).toString());
  if (!cfg) return NextResponse.redirect(publicUrl("/login?error=google_unavailable", req));
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (!(await allowPersistent(getRateLimitStore(), `google:ip:${ip}`, 30, 15 * 60 * 1000))) {
    return NextResponse.redirect(publicUrl("/login?error=google_failed", req));
  }
  const v = newStartValues();
  const res = NextResponse.redirect(googleAuthorizeUrl(cfg, v));
  res.cookies.set("aa_google", packCookie(v), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/api/auth/google", maxAge: 600 });
  return res;
}
