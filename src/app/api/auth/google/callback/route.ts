import { NextResponse } from "next/server";
import { getStore, SESSION_COOKIE } from "@/lib/auth/index.ts";
import { sessionCookieOptions } from "@/lib/auth/cookie.ts";
import { completeGoogleSignIn } from "@/lib/auth/google-flow.ts";
import { googleOAuthFromEnv } from "@/integrations/google/oauth.ts";
import { getAuditStore, recordAudit } from "@/lib/audit/index.ts";
import { logError } from "@/lib/ops/log.ts";
import { publicUrl } from "@/lib/public-url.ts";

// Public route (sign-in): Google sends the person back here. The gate is the checked state cookie and the verified ID token
// (completeGoogleSignIn). Only an existing, active user gets a session; Google never creates users.
export async function GET(req: Request) {
  const cfg = googleOAuthFromEnv(publicUrl("/api/auth/google/callback", req).toString());
  if (!cfg) return NextResponse.redirect(publicUrl("/login?error=google_unavailable", req));
  const q = new URL(req.url).searchParams;
  const cookie = req.headers.get("cookie")?.split(/;\s*/).find((c) => c.startsWith("aa_google="))?.slice("aa_google=".length);
  const outcome = await completeGoogleSignIn({
    store: getStore(), cfg, cookie, query: { code: q.get("code"), state: q.get("state"), error: q.get("error") },
    audit: async ({ action, user, summary }) => {
      if (user) await recordAudit({ id: user.id, email: user.email }, { action, entityType: "user", entityId: user.id, summary });
      else await getAuditStore().record(null, { action, entityType: "user", summary }).catch((e) => logError("audit.record_failed", e, { action }));
    },
  });
  const res = NextResponse.redirect(publicUrl(outcome.kind === "ok" ? "/" : `/login?error=${outcome.kind === "denied" ? "google_denied" : "google_failed"}`, req));
  res.cookies.set("aa_google", "", { path: "/api/auth/google", maxAge: 0 });
  if (outcome.kind === "ok") res.cookies.set(SESSION_COOKIE, outcome.sessionToken, sessionCookieOptions(outcome.expiresAt));
  return res;
}
