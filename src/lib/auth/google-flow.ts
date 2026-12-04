// The Google callback, as one testable function: check the return trip, verify the ID token, find the EXISTING active user.
// Google never creates users. Unknown, deactivated and unverified all end the same way for the person (`denied`).
import { createSessionForUser, normalizeEmail } from "./core.ts";
import type { AuthStore, AuthUser } from "./store.ts";
import { GoogleAuthError, sameSecret, tokenKeyId, unpackCookie, verifyIdToken } from "./google.ts";
import { exchangeGoogleCode, fetchGoogleKeys, type FetchLike, type GoogleOAuthConfig } from "../../integrations/google/oauth.ts";

export type GoogleOutcome =
  | { kind: "ok"; sessionToken: string; expiresAt: Date; user: AuthUser }
  | { kind: "failed" }   // the trip itself did not check out (cookie, state, code, token)
  | { kind: "denied" };  // Google says who they are, but they may not sign in here

export type GoogleAudit = (e: { action: string; user: AuthUser | null; summary: string }) => Promise<void> | void;

export async function completeGoogleSignIn(a: {
  store: AuthStore; cfg: GoogleOAuthConfig; doFetch?: FetchLike; now?: () => Date; audit?: GoogleAudit;
  cookie: string | undefined; query: { code?: string | null; state?: string | null; error?: string | null };
}): Promise<GoogleOutcome> {
  const now = a.now ?? (() => new Date());
  const fetcher = a.doFetch ?? fetch;
  const start = unpackCookie(a.cookie);
  const { code, state, error } = a.query;
  if (!start || error || !code || !state || !sameSecret(state, start.state)) return { kind: "failed" };

  let claims;
  try {
    const idToken = await exchangeGoogleCode(a.cfg, code, start.verifier, fetcher);
    const kid = tokenKeyId(idToken);
    let keys = await fetchGoogleKeys(a.cfg, fetcher);
    if (!keys.some((k) => k.kid === kid)) keys = await fetchGoogleKeys(a.cfg, fetcher, { refresh: true });
    claims = verifyIdToken(idToken, { clientId: a.cfg.clientId, nonce: start.nonce, now: now(), keys });
  } catch (e) {
    if (e instanceof GoogleAuthError && e.code === "email_not_verified") {
      await a.audit?.({ action: "auth.google_refused", user: null, summary: "Google sign-in refused: email not verified by Google" });
      return { kind: "denied" };
    }
    return { kind: "failed" };
  }

  const email = normalizeEmail(claims.email);
  const user = await a.store.findUserByEmail(email);
  if (!user || !user.active) {
    await a.audit?.({ action: "auth.google_refused", user: null, summary: `Google sign-in refused for ${email}: ${user ? "account is turned off" : "no such user"}` });
    return { kind: "denied" };
  }
  const session = await createSessionForUser(a.store, user, now);
  await a.audit?.({ action: "auth.login_google", user, summary: `${user.fullName} signed in with Google` });
  return { kind: "ok", ...session };
}
