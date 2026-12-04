import { randomBytes } from "node:crypto";

// A photo taken in the CRM has to reach CompanyCam, and CompanyCam downloads photos from an address. So the bytes wait
// here, in memory only, behind an unguessable one-time address that dies after a single download or a few minutes.
// Nothing is written to disk or the database. (One server instance holds it, which is how the app runs today.)
export const HANDOFF_TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 20;

type Entry = { bytes: Uint8Array; type: string; expires: number };
const g = globalThis as unknown as { __aaHandoff?: Map<string, Entry> };
const store = () => (g.__aaHandoff ??= new Map());

function sweep(now: number) {
  for (const [k, v] of store()) if (v.expires <= now) store().delete(k);
}

/** Park a photo and return its token, or null when too many are waiting. */
export function putHandoff(bytes: Uint8Array, type: string, now: number = Date.now()): string | null {
  sweep(now);
  if (store().size >= MAX_ENTRIES) return null;
  const token = randomBytes(32).toString("base64url");
  store().set(token, { bytes, type, expires: now + HANDOFF_TTL_MS });
  return token;
}

/** The photo for this token, once. Expired and unknown tokens give null. */
export function takeHandoff(token: string, now: number = Date.now()): { bytes: Uint8Array; type: string } | null {
  sweep(now);
  const e = store().get(token);
  if (!e) return null;
  store().delete(token);
  return { bytes: e.bytes, type: e.type };
}

export function dropHandoff(token: string) { store().delete(token); }
