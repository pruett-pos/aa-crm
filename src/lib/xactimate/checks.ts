// What the review screen must show: numbers that do not add up, and anything missing. Pure; money math is in rules.ts.
import { xactimateLineMismatches, xactimateSummaryMismatches, type XactimateLineNumbers, type XactimateSummary } from "../rules.ts";
import type { CheckResult } from "./types.ts";

const LINE_FIELDS = ["quantity", "unitPriceCents", "taxCents", "opCents", "rcvCents", "depreciationCents", "acvCents"] as const;
const REQUIRED_SUMMARY: (keyof XactimateSummary)[] = [
  "lineItemTotalCents", "materialTaxCents", "overheadCents", "profitCents", "rcvCents", "depreciationCents", "acvCents",
];

export function checkEstimate(lines: (XactimateLineNumbers & { unit?: string | null })[], summary: XactimateSummary): CheckResult {
  return {
    lineMismatches: lines.map((l, index) => ({ index, mismatches: xactimateLineMismatches(l) })).filter((x) => x.mismatches.length > 0),
    summaryMismatches: xactimateSummaryMismatches(lines, summary),
    unreadableLines: lines.flatMap((l, i) => (LINE_FIELDS.some((f) => l[f] === null) || !l.unit ? [i] : [])),
    missingSummary: REQUIRED_SUMMARY.filter((k) => summary[k] === null),
  };
}

/** Nothing unread and nothing that fails to add up. */
export const isClean = (c: CheckResult) =>
  c.lineMismatches.length === 0 && c.summaryMismatches.length === 0 && c.unreadableLines.length === 0 && c.missingSummary.length === 0;
