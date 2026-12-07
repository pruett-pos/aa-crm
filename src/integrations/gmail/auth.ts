// Google Workspace service account with domain-wide delegation, impersonating ONE mailbox (billing@). The signed JWT is
// exchanged for a short-lived access token (OAuth 2.0 JWT bearer grant). No Google SDK: node:crypto signs RS256.
import { createSign } from "node:crypto";
import type { FetchLike } from "../companycam/client.ts";

/**
 * Read the mail, create the CRM/ labels, and add labels to a message. gmail.modify is needed ONLY to add labels: the
 * client in client.ts has no delete, trash, send, forward or draft call. In the Workspace admin console, domain-wide
 * delegation for this service account should list exactly these three scopes.
 */
export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.labels",
  "https://www.googleapis.com/auth/gmail.modify",
] as const;
export const TOKEN_URL = "https://oauth2.googleapis.com/token";

export type ServiceAccount = { clientEmail: string; privateKey: string; mailbox: string };

/** GMAIL_SERVICE_ACCOUNT_KEY is the service account's JSON key, base64-encoded; GMAIL_MAILBOX the address to read. */
export function serviceAccountFromEnv(env: NodeJS.ProcessEnv = process.env): ServiceAccount | null {
  const mailbox = env.GMAIL_MAILBOX?.trim();
  const raw = env.GMAIL_SERVICE_ACCOUNT_KEY?.trim();
  if (!mailbox || !raw) return null;
  try {
    const key = JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as { client_email?: string; private_key?: string };
    if (!key.client_email || !key.private_key) return null;
    return { clientEmail: key.client_email, privateKey: key.private_key, mailbox };
  } catch {
    return null;
  }
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** The signed assertion: issued by the service account, acting as `mailbox`, for the Gmail scopes, valid 1 hour. */
export function signAssertion(sa: ServiceAccount, now: Date = new Date()): string {
  const iat = Math.floor(now.getTime() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: sa.clientEmail, sub: sa.mailbox, scope: GMAIL_SCOPES.join(" "), aud: TOKEN_URL, iat, exp: iat + 3600 }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${b64url(signer.sign(sa.privateKey))}`;
}

export class GmailAuthError extends Error {}

/** Returns a function that hands out an access token, fetching a new one a minute before the old one expires. */
export function createTokenSource(sa: ServiceAccount, fetchFn: FetchLike = (u, i) => fetch(u, i), clock: () => Date = () => new Date()) {
  let cached: { token: string; expiresAt: number } | null = null;
  return async (): Promise<string> => {
    const now = clock();
    if (cached && cached.expiresAt - 60_000 > now.getTime()) return cached.token;
    const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signAssertion(sa, now) });
    const res = await fetchFn(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !json.access_token) throw new GmailAuthError(`token exchange failed: ${res.status} ${json.error ?? ""}`.trim());
    cached = { token: json.access_token, expiresAt: now.getTime() + (json.expires_in ?? 3600) * 1000 };
    return cached.token;
  };
}
