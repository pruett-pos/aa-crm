// Which job a supplier receipt belongs to. Pure: the candidates come from the agent store, the receipt fields from the
// extraction. Only the receipt's PO, job field, ship-to and customer name are used, never free text from the email, so
// a message cannot talk its way onto a job.
import { normalizeStreet } from "../companycam/address.ts";
import type { Division } from "../rules.ts";
import type { Suggestion } from "./types.ts";

export type JobCandidate = {
  jobId: string; jobNumber: number; stage: string; divisions: Division[];
  poReference: string | null; street: string; city: string; zip: string; lastName: string; customerName: string;
};
export type ReceiptKeys = { poNumber: string | null; jobReference: string | null; shipTo: string | null; customerName: string | null };

export const SCORE = { po: 100, jobNumber: 90, address: 80, nameAndNumber: 50, nameOnly: 20 } as const;
/** A match this strong may be applied without a person, if it is the only one and everything else checks out. */
export const AUTO_APPLY_MIN = SCORE.address;
/** A second job scoring this much makes the match ambiguous. */
export const AMBIGUOUS_MIN = SCORE.nameAndNumber;

const poKey = (s: string) => s.replace(/[\s-]/g, "").toUpperCase();
const words = (s: string) => s.toLowerCase().split(/[^a-z']+/).filter(Boolean);

/** Job numbers written in a PO or job field: "Job 1234", "J1234", "J-1234", "#1234", or a job field that is only digits. */
export function jobNumbersIn(text: string | null, wholeFieldIsNumber = false): number[] {
  if (!text) return [];
  const out = new Set<number>();
  for (const m of text.matchAll(/(?:\bjob\s*#?\s*|\bj-?|#)(\d{1,7})\b/gi)) out.add(Number(m[1]));
  if (wholeFieldIsNumber) { const only = text.match(/^\s*(\d{1,7})\s*$/); if (only) out.add(Number(only[1])); }
  return [...out];
}

/** The house number at the start of a street ("123 Test St" -> "123"). */
const houseNumber = (s: string) => s.trim().match(/^(\d+[a-z]?)\b/i)?.[1]?.toLowerCase() ?? null;

/** Same street and the same zip (or, with no zip printed, the same city). */
export function addressMatches(shipTo: string | null, job: Pick<JobCandidate, "street" | "city" | "zip">): boolean {
  if (!shipTo) return false;
  const ship = normalizeStreet(shipTo);
  const street = normalizeStreet(job.street);
  if (!street || !(ship === street || ship.startsWith(`${street} `))) return false;
  const zips = shipTo.match(/\b\d{5}\b/g) ?? [];
  if (zips.length) return zips.some((z) => z === job.zip.slice(0, 5));
  return ship.includes(normalizeStreet(job.city));
}

export type Scored = { job: JobCandidate; score: number; why: string[] };

export function scoreJob(r: ReceiptKeys, job: JobCandidate): Scored {
  const why: string[] = [];
  let score = 0;
  const hit = (s: number, reason: string) => { why.push(reason); score = Math.max(score, s); };
  if (job.poReference) {
    const po = poKey(job.poReference);
    if (r.poNumber && poKey(r.poNumber) === po) hit(SCORE.po, `PO ${r.poNumber} matches job ${job.jobNumber}'s materials order`);
    else if (r.jobReference && poKey(r.jobReference) === po) hit(SCORE.po, `Job field ${r.jobReference} matches job ${job.jobNumber}'s materials order PO`);
  }
  const numbers = [...jobNumbersIn(r.poNumber), ...jobNumbersIn(r.jobReference, true)];
  if (numbers.includes(job.jobNumber)) hit(SCORE.jobNumber, `Job number ${job.jobNumber} is written on the receipt`);
  if (addressMatches(r.shipTo, job)) hit(SCORE.address, `Ship-to address matches ${job.street}`);
  const nameText = [r.customerName, r.jobReference, r.poNumber].filter(Boolean).join(" ");
  const named = job.lastName.length > 1 && words(nameText).includes(job.lastName.toLowerCase());
  if (named) {
    const num = houseNumber(job.street);
    if (num && r.shipTo && houseNumber(r.shipTo) === num) hit(SCORE.nameAndNumber, `Customer ${job.lastName} and house number ${num} match`);
    else hit(SCORE.nameOnly, `Customer name ${job.lastName} is on the receipt`);
  }
  return { job, score, why };
}

/** Every candidate that matched at all, best first (ties: newest job first). */
export function rankJobs(r: ReceiptKeys, jobs: readonly JobCandidate[]): Scored[] {
  return jobs.map((j) => scoreJob(r, j)).filter((s) => s.score > 0).sort((a, b) => b.score - a.score || b.job.jobNumber - a.job.jobNumber);
}

export const toSuggestions = (ranked: Scored[]): Suggestion[] =>
  ranked.slice(0, 3).map((s) => ({ jobId: s.job.jobId, jobNumber: s.job.jobNumber, score: s.score, why: s.why, label: `Job ${s.job.jobNumber}: ${s.job.customerName} · ${s.job.street}, ${s.job.city}` }));

export type Decision =
  | { apply: true; job: JobCandidate; division: Division; confidence: number; reason: string }
  | { apply: false; confidence: number; reason: string };

/**
 * Auto-apply only when exactly one job is a strong match (PO, job number, or exact address), no other job is even a
 * fair match, the totals add up, the trade is known, and nothing in the email tried to give instructions.
 */
export function decide(a: { ranked: Scored[]; totalsOk: boolean; division: Division | null; containsInstructions: boolean; hasInvoiceNumber: boolean }): Decision {
  const top = a.ranked[0];
  if (!top) return { apply: false, confidence: 0, reason: "No job matched the PO, job number, address or customer name." };
  const reason = top.why.join("; ");
  const no = (why: string) => ({ apply: false as const, confidence: top.score, reason: `${why} Best match: ${reason}.` });
  if (a.containsInstructions) return no("The email or receipt contains instructions, so a person must check it.");
  if (top.score < AUTO_APPLY_MIN) return no("No strong match (PO, job number or exact address).");
  const rivals = a.ranked.slice(1).filter((s) => s.score >= AMBIGUOUS_MIN);
  if (rivals.length) return no(`More than one job matches (jobs ${[top, ...rivals].map((s) => s.job.jobNumber).join(", ")}).`);
  if (!a.hasInvoiceNumber) return no("No invoice number was printed.");
  if (!a.totalsOk) return no("Subtotal, tax and total don't add up.");
  if (!a.division) return no(`Job ${top.job.jobNumber} has more than one trade and the receipt doesn't say which.`);
  return { apply: true, job: top.job, division: a.division, confidence: top.score, reason };
}
