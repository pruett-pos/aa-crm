// Turn a reviewed Xactimate estimate into carrier-priced scopes of work, one per trade.
// Revenue: the carrier's lines as priced (kind 'carrier': quantity x carrier unit price, plus tax and O&P lines), so a
// trade's sale = the sum of its lines' RCV. Cost: A&A's mapped material and labor lines (no customer price).
// Pure; totals go through scopeTotals in rules.ts, the same as every other scope.
import { scopeTotals, type Division } from "../rules.ts";
import type { ComputedItem, ComputedScope, Product } from "../scopes/types.ts";
import { costItemsFor, matchKey, MappingError } from "./mapping.ts";
import type { Mapping, ReviewedLine } from "./types.ts";

export type CarrierScope = ComputedScope & { pricing: "carrier" };

/** Carrier units as a scope unit (sq, lf, ea): 1 to 8 letters. */
const scopeUnit = (u: string) => (/^[a-z]{1,8}$/.test(u.toLowerCase()) ? u.toLowerCase() : "ea");

export function buildCarrierScopes(a: {
  title: string;
  lines: ReviewedLine[];
  /** Section match key -> trade, for every section in the lines. */
  sectionTrades: Map<string, Division>;
  /** Line match key -> mapping, for every line. */
  mappings: Map<string, Mapping>;
  products: Map<string, Product>;
  jobDivisions: readonly Division[];
}): CarrierScope[] {
  const byDivision = new Map<Division, ReviewedLine[]>();
  for (const l of a.lines) {
    const d = a.sectionTrades.get(matchKey(l.section));
    if (!d) throw new MappingError(`Choose a trade for the ${l.section} section`);
    if (!a.jobDivisions.includes(d)) throw new MappingError(`${l.section}: that trade isn't on this job`);
    byDivision.set(d, [...(byDivision.get(d) ?? []), l]);
  }
  const out: CarrierScope[] = [];
  for (const division of a.jobDivisions) {
    const lines = byDivision.get(division);
    if (!lines) continue;
    const items: Omit<ComputedItem, "sortOrder">[] = [];
    for (const l of lines) {
      const description = l.note ? `${l.description} (${l.note})` : l.description;
      items.push({
        kind: "carrier", productId: null, description: description.slice(0, 200), quantity: l.quantity,
        unitCostCents: 0, unitPriceCents: l.unitPriceCents, color: null, unit: scopeUnit(l.unit),
      });
    }
    const tax = lines.reduce((s, l) => s + l.taxCents, 0);
    const op = lines.reduce((s, l) => s + l.opCents, 0);
    if (tax) items.push({ kind: "carrier", productId: null, description: "Material sales tax", quantity: 1, unitCostCents: 0, unitPriceCents: tax, color: null, unit: "ea" });
    if (op) items.push({ kind: "carrier", productId: null, description: "Overhead and profit", quantity: 1, unitCostCents: 0, unitPriceCents: op, color: null, unit: "ea" });
    for (const l of lines) {
      const m = a.mappings.get(matchKey(l.description));
      if (!m) throw new MappingError(`Map "${l.description}" to A&A's cost`);
      items.push(...costItemsFor(l, m, a.products));
    }
    const sorted: ComputedItem[] = items.map((it, i) => ({ ...it, sortOrder: i }));
    out.push({
      division, tier: "good", title: a.title.slice(0, 120) || "Insurance scope", targetMarginBps: 0, pricing: "carrier",
      items: sorted, ...scopeTotals(sorted),
    });
  }
  return out;
}
