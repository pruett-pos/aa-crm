// The banner the CSR sees while typing a phone number: who the caller is and who the call would route to.
// It uses routeLead, the same function that saves the job, so the banner and the result cannot disagree.
import type { Division } from "../rules.ts";
import { phoneSearchDigits } from "./phone.ts";
import { routeLead, type Market, type PmRow } from "./routing.ts";
import type { CustomerHit } from "./types.ts";

/** Look up once the CSR has typed 7 or more digits. */
export const shouldLookup = (raw: string): boolean => phoneSearchDigits(raw) !== null;

export type Recommendation =
  | { kind: "previous_estimator"; userId: string }
  | { kind: "division_pm"; userId: string; division: Division }
  /** An existing customer with no previous estimator, before a division is chosen. */
  | { kind: "pick_division" }
  | { kind: "none" };

export type MatchSummary = {
  customerId: string;
  name: string;
  phone: string | null;
  email: string | null;
  addresses: { propertyId: string; line: string; market: Market; jobs: { id: string; jobNumber: number; stage: string }[] }[];
  pastJobs: { id: string; jobNumber: number; stage: string; address: string }[];
  recommendation: Recommendation;
};

export function summarizeMatch(hit: CustomerHit, ctx: { pmRows: PmRow[]; divisions: Division[]; market: Market | null }): MatchSummary {
  const addresses = hit.properties.map((p) => ({
    propertyId: p.id, line: `${p.street}, ${p.city}, ${p.state} ${p.zip}`, market: p.market, jobs: p.jobs,
  }));
  const pastJobs = addresses
    .flatMap((a) => a.jobs.map((j) => ({ ...j, address: a.line })))
    .sort((a, b) => b.jobNumber - a.jobNumber);

  let recommendation: Recommendation;
  if (hit.lastEstimatorId) {
    recommendation = { kind: "previous_estimator", userId: hit.lastEstimatorId };
  } else if (ctx.divisions.length === 0) {
    recommendation = { kind: "pick_division" };
  } else {
    const market = ctx.market ?? hit.properties[0]?.market ?? "west_plains";
    const r = routeLead({ lastEstimatorId: null, divisions: ctx.divisions, market, pmRows: ctx.pmRows });
    recommendation = r.productionManagerId
      ? { kind: "division_pm", userId: r.productionManagerId, division: ctx.divisions[0] }
      : { kind: "none" };
  }
  return { customerId: hit.id, name: `${hit.firstName} ${hit.lastName}`, phone: hit.phone, email: hit.email, addresses, pastJobs, recommendation };
}

