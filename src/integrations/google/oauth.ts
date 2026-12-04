// Google sign-in endpoints (OpenID Connect). The only place that talks to Google for sign-in.
// Tokens, codes and the client secret are never logged. In production the endpoints are Google's; other environments may
// point at a fake server with GOOGLE_OAUTH_AUTH_URL / GOOGLE_OAUTH_TOKEN_URL / GOOGLE_OAUTH_JWKS_URL for testing.
import { withTimeout } from "../../lib/http/timeout.ts";
import { pkceChallenge, type Jwk } from "../../lib/auth/google.ts";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export type GoogleOAuthConfig = { clientId: string; clientSecret: string; redirectUri: string; authUrl: string; tokenUrl: string; jwksUrl: string };

export function googleOAuthFromEnv(redirectUri: string, env: Record<string, string | undefined> = process.env): GoogleOAuthConfig | null {
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID?.trim(), clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const dev = env.NODE_ENV !== "production";
  return {
    clientId, clientSecret, redirectUri,
    authUrl: (dev && env.GOOGLE_OAUTH_AUTH_URL) || "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: (dev && env.GOOGLE_OAUTH_TOKEN_URL) || "https://oauth2.googleapis.com/token",
    jwksUrl: (dev && env.GOOGLE_OAUTH_JWKS_URL) || "https://www.googleapis.com/oauth2/v3/certs",
  };
}

export function googleAuthorizeUrl(c: GoogleOAuthConfig, v: { state: string; nonce: string; verifier: string }): string {
  const q = new URLSearchParams({
    client_id: c.clientId, redirect_uri: c.redirectUri, response_type: "code", scope: "openid email",
    state: v.state, nonce: v.nonce, code_challenge: pkceChallenge(v.verifier), code_challenge_method: "S256", prompt: "select_account",
  });
  return `${c.authUrl}?${q.toString()}`;
}

export class GoogleHttpError extends Error {}

/** Trade the one-time code (plus the PKCE verifier) for tokens. Returns only the ID token. */
export async function exchangeGoogleCode(c: GoogleOAuthConfig, code: string, verifier: string, doFetch: FetchLike = fetch): Promise<string> {
  let res: Response;
  try {
    res = await withTimeout(10_000, (signal) => doFetch(c.tokenUrl, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, signal,
      body: new URLSearchParams({ code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: c.redirectUri, grant_type: "authorization_code", code_verifier: verifier }).toString(),
    }));
  } catch { throw new GoogleHttpError("network"); }
  if (!res.ok) throw new GoogleHttpError(`token_${res.status}`);
  const body = (await res.json().catch(() => null)) as { id_token?: unknown } | null;
  if (!body || typeof body.id_token !== "string") throw new GoogleHttpError("no_id_token");
  return body.id_token;
}

let cache: { url: string; keys: Jwk[]; at: number } | null = null;
const JWKS_TTL_MS = 60 * 60 * 1000;

/** Google's public signing keys, cached an hour. `refresh` skips the cache (used once when a token names an unknown key). */
export async function fetchGoogleKeys(c: GoogleOAuthConfig, doFetch: FetchLike = fetch, opts: { refresh?: boolean; now?: number } = {}): Promise<Jwk[]> {
  const now = opts.now ?? Date.now();
  if (!opts.refresh && cache && cache.url === c.jwksUrl && now - cache.at < JWKS_TTL_MS) return cache.keys;
  let res: Response;
  try { res = await withTimeout(10_000, (signal) => doFetch(c.jwksUrl, { headers: { Accept: "application/json" }, signal })); } catch { throw new GoogleHttpError("network"); }
  if (!res.ok) throw new GoogleHttpError(`jwks_${res.status}`);
  const body = (await res.json().catch(() => null)) as { keys?: Jwk[] } | null;
  if (!body || !Array.isArray(body.keys)) throw new GoogleHttpError("bad_jwks");
  cache = { url: c.jwksUrl, keys: body.keys, at: now };
  return body.keys;
}
export const clearGoogleKeyCache = () => { cache = null; };
