// Sign in with Google (OpenID Connect, authorization code + PKCE). Pure checks only: no network, no cookies.
// The ID token is verified here: RS256 signature against Google's published keys, issuer, audience, expiry, nonce and a verified email.
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";

export type Jwk = { kid?: string; kty: string; alg?: string; n?: string; e?: string; use?: string };
export type IdTokenClaims = { iss: string; aud: string; sub: string; exp: number; iat?: number; nonce?: string; email: string; email_verified: boolean; hd?: string };

export const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const SKEW_SECONDS = 60;

export class GoogleAuthError extends Error {
  code: string;
  constructor(code: string) { super(code); this.code = code; }
}

const b64url = (b: Buffer) => b.toString("base64url");
export const randomToken = (bytes = 32) => b64url(randomBytes(bytes));
/** PKCE S256: base64url(SHA-256(verifier)). */
export const pkceChallenge = (verifier: string) => b64url(createHash("sha256").update(verifier).digest());

export type StartValues = { state: string; nonce: string; verifier: string };
export const newStartValues = (): StartValues => ({ state: randomToken(24), nonce: randomToken(24), verifier: randomToken(48) });
/** Kept in one short-lived HttpOnly cookie. All three parts are base64url, so "." is a safe separator. */
export const packCookie = (v: StartValues) => `${v.state}.${v.nonce}.${v.verifier}`;
export function unpackCookie(raw: string | undefined): StartValues | null {
  const parts = (raw ?? "").split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]{16,200}$/.test(p))) return null;
  return { state: parts[0], nonce: parts[1], verifier: parts[2] };
}
export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const decode = (part: string) => Buffer.from(part, "base64url");
function json<T>(part: string): T {
  try { return JSON.parse(decode(part).toString("utf8")) as T; } catch { throw new GoogleAuthError("malformed_token"); }
}

/** The key id named by the token header (so the caller can fetch or refetch the right key), after checking alg. */
export function tokenKeyId(idToken: string): string {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new GoogleAuthError("malformed_token");
  const header = json<{ alg?: string; kid?: string }>(parts[0]);
  if (header.alg !== "RS256") throw new GoogleAuthError("bad_alg");
  if (!header.kid) throw new GoogleAuthError("no_kid");
  return header.kid;
}

export function verifyIdToken(
  idToken: string,
  a: { clientId: string; nonce: string; now: Date; keys: Jwk[] },
): IdTokenClaims {
  const kid = tokenKeyId(idToken);
  const [h, p, s] = idToken.split(".");
  const jwk = a.keys.find((k) => k.kid === kid && k.kty === "RSA");
  if (!jwk) throw new GoogleAuthError("unknown_key");
  let ok = false;
  try {
    ok = verify("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk as never, format: "jwk" }), decode(s));
  } catch { ok = false; }
  if (!ok) throw new GoogleAuthError("bad_signature");

  const c = json<Partial<IdTokenClaims>>(p);
  const nowSec = Math.floor(a.now.getTime() / 1000);
  if (!c.iss || !GOOGLE_ISSUERS.includes(c.iss)) throw new GoogleAuthError("bad_issuer");
  const aud = (c as { aud?: unknown }).aud;
  if (aud !== a.clientId) throw new GoogleAuthError("bad_audience");
  if (typeof c.exp !== "number" || c.exp + SKEW_SECONDS <= nowSec) throw new GoogleAuthError("expired");
  if (typeof c.iat === "number" && c.iat - SKEW_SECONDS > nowSec) throw new GoogleAuthError("issued_in_future");
  if (typeof c.nonce !== "string" || !sameSecret(c.nonce, a.nonce)) throw new GoogleAuthError("bad_nonce");
  if (typeof c.email !== "string" || !c.email) throw new GoogleAuthError("no_email");
  if (c.email_verified !== true) throw new GoogleAuthError("email_not_verified");
  return c as IdTokenClaims;
}
