// Global search rules: how a query is read, who may find what, and what each person is allowed to see in a result.
import { STAGES, type Division } from "../rules.ts";
import type { AuthUser } from "../auth/store.ts";
import type { SearchCriteria, SearchHit, SearchRow, SearchScope, SearchStore } from "./types.ts";

export const MIN_TEXT_CHARS = 2;
export const MIN_PHONE_DIGITS = 4;
export const MAX_TOKENS = 4;
export const MAX_RESULTS = 12;
/** Stages a trade must be in before a crew leader can see the job (matches tradeRights in production/rights.ts). */
export const CREW_TRADE_STATUSES = ["scheduled", "in_production", "complete"] as const;
/** Stages from contract onward: where a Production Manager's access starts (matches canReadScopes). */
export const PM_STAGES: readonly string[] = STAGES.slice(STAGES.indexOf("contract_signed"));

const clean = (s: string) => s.normalize("NFKC").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

/**
 * Read what was typed. Digits only (spaces, dashes, brackets allowed): 4+ digits match the END of a phone number, and up
 * to 6 digits are also tried as a job number. "job 123" or "#123" is a job number. Anything else is words that must each
 * match a name or part of the address. Returns null when there is too little to search on.
 */
export function parseQuery(raw: string, addressOnly = false): SearchCriteria | null {
  const q = clean(raw);
  if (!q) return null;
  const jobWord = q.match(/^(?:job\s*#?|#)\s*(\d{1,9})$/i);
  if (jobWord) return { tokens: [], phoneDigits: null, jobNumber: Number(jobWord[1]), addressOnly };

  if (/^[\d\s()+\-.]+$/.test(q)) {
    const digits = q.replace(/\D/g, "");
    if (digits.length === 0) return null;
    const phone = digits.length >= MIN_PHONE_DIGITS && !addressOnly
      ? (digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits.slice(-10))
      : null;
    const jobNumber = digits.length <= 6 && digits.length === q.replace(/\s/g, "").length ? Number(digits) : null;
    if (phone === null && jobNumber === null) return null;
    return { tokens: [], phoneDigits: phone, jobNumber, addressOnly };
  }

  if (q.replace(/\s/g, "").length < MIN_TEXT_CHARS) return null;
  return { tokens: q.split(" ").slice(0, MAX_TOKENS), phoneDigits: null, jobNumber: null, addressOnly };
}

/** The jobs this person may find. Null when their role has no access to search results at all. */
export function scopeFor(user: Pick<AuthUser, "id" | "role">, pmDivisions: readonly Division[]): SearchScope | null {
  switch (user.role) {
    case "admin": case "csr": case "accounting": return { kind: "all" };
    case "estimator": return { kind: "estimator", userId: user.id };
    case "production_manager": return { kind: "pm", userId: user.id, divisions: [...pmDivisions] };
    case "crew_leader": return { kind: "crew", userId: user.id };
    default: return null;
  }
}

const lower = (s: string) => s.toLowerCase();

/** Does the row match? Used by the in-memory store; the database store expresses the same rule in SQL. */
export function rowMatches(row: SearchRow, c: SearchCriteria): boolean {
  if (c.jobNumber !== null && row.jobNumber === c.jobNumber) return true;
  if (c.phoneDigits && row.phoneDigits && row.phoneDigits.endsWith(c.phoneDigits)) return true;
  if (c.tokens.length === 0) return false;
  const fields = c.addressOnly ? [row.street, row.city, row.zip] : [row.firstName, row.lastName, row.street, row.city, row.zip];
  return c.tokens.every((t) => fields.some((f) => lower(f).includes(lower(t))));
}

/** Turn a row into what this person may see. Crew leaders never get a customer's name or phone. */
export function shapeHit(user: Pick<AuthUser, "role">, row: SearchRow, c: SearchCriteria): SearchHit {
  const crew = user.role === "crew_leader";
  const byPhone = !!c.phoneDigits && !!row.phoneDigits && row.phoneDigits.endsWith(c.phoneDigits);
  const byJob = c.jobNumber !== null && row.jobNumber === c.jobNumber;
  const nameHit = c.tokens.some((t) => lower(`${row.firstName} ${row.lastName}`).includes(lower(t)));
  const matchedOn: SearchHit["matchedOn"] = byJob ? "job" : byPhone ? "phone" : nameHit && !crew ? "customer" : "address";
  return {
    jobId: row.jobId, jobNumber: row.jobNumber, stage: row.stage, jobType: row.jobType, divisions: row.divisions,
    address: `${row.street}, ${row.city}`,
    customerName: crew ? null : `${row.firstName} ${row.lastName}`,
    phone: crew || !byPhone ? null : row.phone,
    matchedOn,
  };
}

/** Run a search for one person. Empty when the query is too short or the role may not search. */
export async function searchFor(store: SearchStore, user: Pick<AuthUser, "id" | "role">, q: string): Promise<SearchHit[]> {
  const criteria = parseQuery(q, user.role === "crew_leader");
  if (!criteria) return [];
  const divisions = user.role === "production_manager" ? await store.pmDivisions(user.id) : [];
  const scope = scopeFor(user, divisions);
  if (!scope) return [];
  const rows = await store.findJobs(scope, criteria, MAX_RESULTS);
  return rows.map((r) => shapeHit(user, r, criteria));
}
