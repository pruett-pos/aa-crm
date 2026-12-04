// Sign in with Google: ID token checks, PKCE and state, and who may get a session (existing active users only).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, createHash } from "node:crypto";
import { MemoryAuthStore } from "../src/lib/auth/store.ts";
import { getSessionUser } from "../src/lib/auth/core.ts";
import { GoogleAuthError, newStartValues, packCookie, pkceChallenge, unpackCookie, verifyIdToken } from "../src/lib/auth/google.ts";
import { completeGoogleSignIn, type GoogleAudit } from "../src/lib/auth/google-flow.ts";
import { clearGoogleKeyCache, googleAuthorizeUrl, googleOAuthFromEnv } from "../src/integrations/google/oauth.ts";

const CLIENT = "client-123.apps.googleusercontent.com";
const NOW = new Date("2026-12-04T15:00:00Z");
const nowSec = Math.floor(NOW.getTime() / 1000);
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = (pub: typeof publicKey, kid: string) => ({ ...(pub.export({ format: "jwk" }) as object), kid, alg: "RS256", use: "sig" }) as unknown as { kid: string; kty: string };
const KEYS = [jwk(publicKey, "k1")];

const b64 = (o: unknown) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
function sign(claims: Record<string, unknown>, o: { kid?: string; alg?: string; key?: typeof privateKey } = {}) {
  const head = b64({ alg: o.alg ?? "RS256", kid: o.kid ?? "k1", typ: "JWT" });
  const body = b64(claims);
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(o.key ?? privateKey).toString("base64url");
  return `${head}.${body}.${sig}`;
}
const claims = (over: Record<string, unknown> = {}) => ({
  iss: "https://accounts.google.com", aud: CLIENT, sub: "1", exp: nowSec + 3600, iat: nowSec - 5, nonce: "N", email: "Ann@AAQualityRoofing.com", email_verified: true, ...over,
});
const verify = (token: string, nonce = "N", keys = KEYS) => verifyIdToken(token, { clientId: CLIENT, nonce, now: NOW, keys });
const code = (fn: () => unknown) => { try { fn(); return "ok"; } catch (e) { return e instanceof GoogleAuthError ? e.code : "other"; } };

// ---- ID token verification ----
test("a good token verifies", () => { assert.equal(verify(sign(claims())).email, "Ann@AAQualityRoofing.com"); });
test("the other issuer spelling is accepted", () => { assert.equal(code(() => verify(sign(claims({ iss: "accounts.google.com" })))), "ok"); });
test("wrong issuer, audience and nonce are refused", () => {
  assert.equal(code(() => verify(sign(claims({ iss: "https://evil.example" })))), "bad_issuer");
  assert.equal(code(() => verify(sign(claims({ aud: "someone-else" })))), "bad_audience");
  assert.equal(code(() => verify(sign(claims({ aud: [CLIENT] })))), "bad_audience");
  assert.equal(code(() => verify(sign(claims()), "different")), "bad_nonce");
  assert.equal(code(() => verify(sign(claims({ nonce: undefined })))), "bad_nonce");
});
test("expired is refused (with 60 s of clock skew allowed)", () => {
  assert.equal(code(() => verify(sign(claims({ exp: nowSec - 120 })))), "expired");
  assert.equal(code(() => verify(sign(claims({ exp: nowSec - 30 })))), "ok");
  assert.equal(code(() => verify(sign(claims({ iat: nowSec + 600 })))), "issued_in_future");
});
test("an unverified or missing email is refused", () => {
  assert.equal(code(() => verify(sign(claims({ email_verified: false })))), "email_not_verified");
  assert.equal(code(() => verify(sign(claims({ email_verified: "true" })))), "email_not_verified");
  assert.equal(code(() => verify(sign(claims({ email: undefined })))), "no_email");
});
test("a bad signature, a different key, or a tampered payload is refused", () => {
  assert.equal(code(() => verify(sign(claims(), { key: other.privateKey }))), "bad_signature");
  const good = sign(claims());
  const [h, , s] = good.split(".");
  assert.equal(code(() => verify(`${h}.${b64(claims({ email: "boss@aaqualityroofing.com" }))}.${s}`)), "bad_signature");
  assert.equal(code(() => verify(sign(claims(), { kid: "nope" }))), "unknown_key");
});
test("alg none, HS256 and malformed tokens are refused", () => {
  assert.equal(code(() => verify(`${b64({ alg: "none", kid: "k1" })}.${b64(claims())}.`)), "bad_alg");
  assert.equal(code(() => verify(sign(claims(), { alg: "HS256" }))), "bad_alg");
  assert.equal(code(() => verify("not-a-token")), "malformed_token");
  assert.equal(code(() => verify(`${b64({ alg: "RS256" })}.${b64(claims())}.xx`)), "no_kid");
});

// ---- PKCE, state and the start URL ----
test("PKCE challenge is base64url(SHA-256(verifier))", () => {
  const v = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"; // RFC 7636 appendix B
  assert.equal(pkceChallenge(v), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  assert.equal(pkceChallenge("x"), createHash("sha256").update("x").digest("base64url"));
});
test("the cookie round-trips and rejects junk", () => {
  const v = newStartValues();
  assert.deepEqual(unpackCookie(packCookie(v)), v);
  assert.notEqual(newStartValues().state, v.state);
  for (const bad of [undefined, "", "a.b", "a.b.c.d", "short.short.short", "bad chars!.xxxxxxxxxxxxxxxxxxxx.yyyyyyyyyyyyyyyyyyyyyyy"]) assert.equal(unpackCookie(bad), null);
});
test("the start URL carries state, nonce, a PKCE challenge, and {APP_URL}/api/auth/google/callback", () => {
  const cfg = googleOAuthFromEnv("https://crm.aaqualityroofing.com/api/auth/google/callback", { GOOGLE_OAUTH_CLIENT_ID: CLIENT, GOOGLE_OAUTH_CLIENT_SECRET: "s", NODE_ENV: "production" })!;
  const v = newStartValues();
  const u = new URL(googleAuthorizeUrl(cfg, v));
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(u.searchParams.get("redirect_uri"), "https://crm.aaqualityroofing.com/api/auth/google/callback");
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("scope"), "openid email");
  assert.equal(u.searchParams.get("state"), v.state);
  assert.equal(u.searchParams.get("nonce"), v.nonce);
  assert.equal(u.searchParams.get("code_challenge"), pkceChallenge(v.verifier));
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.ok(!u.search.includes(v.verifier), "the verifier itself is never sent");
  assert.ok(!u.search.includes("client_secret"));
});
test("Google is off without both keys, and test endpoints are ignored in production", () => {
  assert.equal(googleOAuthFromEnv("x", { GOOGLE_OAUTH_CLIENT_ID: CLIENT }), null);
  const prod = googleOAuthFromEnv("x", { GOOGLE_OAUTH_CLIENT_ID: CLIENT, GOOGLE_OAUTH_CLIENT_SECRET: "s", NODE_ENV: "production", GOOGLE_OAUTH_TOKEN_URL: "http://evil" })!;
  assert.equal(prod.tokenUrl, "https://oauth2.googleapis.com/token");
});

// ---- the callback: who gets a session ----
const cfg = googleOAuthFromEnv("https://crm.test/api/auth/google/callback", { GOOGLE_OAUTH_CLIENT_ID: CLIENT, GOOGLE_OAUTH_CLIENT_SECRET: "sec", NODE_ENV: "production" })!;
function world(over: { active?: boolean; idClaims?: Record<string, unknown>; keys?: unknown[]; tokenStatus?: number } = {}) {
  clearGoogleKeyCache();
  const store = new MemoryAuthStore();
  store.users.push({ id: "u1", fullName: "Ann Lee", email: "ann@aaqualityroofing.com", role: "estimator", active: over.active ?? true });
  const counts = { sessions: 0 };
  const insert = store.insertSession.bind(store);
  store.insertSession = async (x) => { counts.sessions++; return insert(x); };
  const start = newStartValues();
  const calls: { url: string; body?: string }[] = [];
  const doFetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body as string | undefined });
    if (url === cfg.tokenUrl) return over.tokenStatus && over.tokenStatus !== 200 ? new Response("no", { status: over.tokenStatus }) : Response.json({ id_token: sign(claims({ nonce: start.nonce, ...over.idClaims })), access_token: "x" });
    if (url === cfg.jwksUrl) return Response.json({ keys: over.keys ?? KEYS });
    return new Response("?", { status: 404 });
  };
  const audits: Parameters<GoogleAudit>[0][] = [];
  const run = (q: { code?: string | null; state?: string | null; error?: string | null } = { code: "abc", state: start.state }, cookie: string | null = packCookie(start)) =>
    completeGoogleSignIn({ store, cfg, doFetch, now: () => NOW, audit: (e) => { audits.push(e); }, cookie: cookie ?? undefined, query: q });
  return { store, start, calls, audits, run, counts };
}

test("an active user, matched case-insensitively, gets a session and the sign-in is audited", async () => {
  const w = world();
  const r = await w.run();
  assert.equal(r.kind, "ok");
  if (r.kind !== "ok") return;
  assert.equal(r.user.id, "u1");
  assert.equal((await getSessionUser(w.store, r.sessionToken, () => NOW))?.id, "u1");
  assert.deepEqual(w.audits.map((a) => a.action), ["auth.login_google"]);
  const token = w.calls.find((c) => c.url === cfg.tokenUrl)!;
  assert.ok(token.body!.includes(`code_verifier=${w.start.verifier}`) && token.body!.includes("grant_type=authorization_code"));
});
test("a deactivated user is refused even with a valid Google login, and gets no session", async () => {
  const w = world({ active: false });
  assert.deepEqual(await w.run(), { kind: "denied" });
  assert.equal(w.counts.sessions, 0);
  assert.equal(w.audits[0].action, "auth.google_refused");
  assert.match(w.audits[0].summary, /turned off/);
});
test("an unknown person is refused the same way and Google does NOT create a user", async () => {
  const w = world({ idClaims: { email: "stranger@aaqualityroofing.com" } });
  assert.deepEqual(await w.run(), { kind: "denied" });
  assert.equal(w.store.users.length, 1, "no user was added");
  assert.equal(w.counts.sessions, 0);
  assert.match(w.audits[0].summary, /no such user/);
});
test("unknown and deactivated give the person the identical answer", async () => {
  const a = await world({ active: false }).run();
  const b = await world({ idClaims: { email: "x@y.com" } }).run();
  assert.deepEqual(a, b);
});
test("an unverified Google email is refused", async () => {
  const w = world({ idClaims: { email: "ann@aaqualityroofing.com", email_verified: false } });
  assert.deepEqual(await w.run(), { kind: "denied" });
  assert.equal(w.audits[0].action, "auth.google_refused");
});
test("state mismatch, missing cookie, missing code and a Google error all fail without any network call", async () => {
  for (const make of [
    (w: ReturnType<typeof world>) => w.run({ code: "abc", state: "wrong-state-wrong-state" }),
    (w: ReturnType<typeof world>) => w.run(undefined, null),
    (w: ReturnType<typeof world>) => w.run({ code: null, state: w.start.state }),
    (w: ReturnType<typeof world>) => w.run({ error: "access_denied", state: w.start.state }),
  ]) {
    const w = world();
    assert.deepEqual(await make(w), { kind: "failed" });
    assert.equal(w.calls.length, 0);
  }
});
test("a bad token (wrong nonce, wrong audience, bad signature) or a failed code exchange fails", async () => {
  assert.deepEqual(await world({ idClaims: { nonce: "other-nonce" } }).run(), { kind: "failed" });
  assert.deepEqual(await world({ idClaims: { aud: "x" } }).run(), { kind: "failed" });
  assert.deepEqual(await world({ keys: [jwk(other.publicKey, "k1")] }).run(), { kind: "failed" });
  assert.deepEqual(await world({ tokenStatus: 400 }).run(), { kind: "failed" });
});
test("an unknown key id makes one refresh of Google's keys, then fails", async () => {
  const w = world({ keys: [jwk(publicKey, "rotated")] });
  assert.deepEqual(await w.run(), { kind: "failed" });
  assert.equal(w.calls.filter((c) => c.url === cfg.jwksUrl).length, 2);
});
