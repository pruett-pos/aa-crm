// Mapping an Xactimate line to what it costs A&A: catalog materials (Pruett Builder price) and/or sub labor rates.
// Pure. Quantities only here; the cost of a material comes from materialUnitCostCents in rules.ts.
import { materialUnitCostCents } from "../rules.ts";
import type { ComputedItem, Product } from "../scopes/types.ts";
import type { Mapping, MappingItem, ReviewedLine } from "./types.ts";

export class MappingError extends Error {}

/** Lines and sections are remembered by their wording, ignoring case, spacing and punctuation. */
export function matchKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9&/%"]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
}

export const MAX_FACTOR = 1000;
export const MAX_MAPPING_ITEMS = 10;
const MAX_UNIT_COST_CENTS = 100_000_000;

/** Check one line's mapping as typed. Returns a problem message, or null. */
export function mappingProblem(items: MappingItem[], noCost: boolean, products: Map<string, Product>, isNew: (productId: string) => boolean): string | null {
  if (noCost) return items.length === 0 ? null : "A line with no A&A cost cannot also have cost items";
  if (items.length === 0) return "Pick a material or a labor item, or mark it as no A&A cost";
  if (items.length > MAX_MAPPING_ITEMS) return `At most ${MAX_MAPPING_ITEMS} cost items per line`;
  for (const it of items) {
    if (!(it.factor > 0) || it.factor > MAX_FACTOR) return "The quantity factor must be above 0";
    if (it.kind === "material") {
      const p = products.get(it.productId);
      if (!p) return "That product is not in the catalog";
      if (p.active === false && isNew(it.productId)) return `${p.name} is no longer sold by Pruett`;
    } else if (it.kind === "labor") {
      if (!it.description.trim()) return "A labor item needs a description";
      if (!/^[a-z]{1,8}$/.test(it.unit)) return "A labor unit should be 1 to 8 letters, like sq or lf";
      if (!Number.isInteger(it.unitCostCents) || it.unitCostCents < 0 || it.unitCostCents > MAX_UNIT_COST_CENTS) return "Enter the labor rate";
    } else return "Unknown cost item";
  }
  return null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * A&A's cost lines for one Xactimate line: quantity = the carrier's quantity x the factor (materials rounded up to whole
 * selling units, labor to 2 decimals). These lines have no customer price; the customer pays the carrier's line.
 */
export function costItemsFor(line: Pick<ReviewedLine, "quantity">, mapping: Pick<Mapping, "items" | "noCost">, products: Map<string, Product>): Omit<ComputedItem, "sortOrder">[] {
  if (mapping.noCost) return [];
  return mapping.items.map((it) => {
    if (it.kind === "material") {
      const p = products.get(it.productId);
      if (!p) throw new MappingError("That product is not in the catalog");
      return {
        kind: "material", productId: p.id, description: p.name, quantity: Math.max(1, Math.ceil(round2(line.quantity * it.factor))),
        unitCostCents: materialUnitCostCents(p), unitPriceCents: 0, color: null, unit: null,
      };
    }
    return {
      kind: "labor", productId: null, description: it.description.trim(), quantity: Math.max(0.01, round2(line.quantity * it.factor)),
      unitCostCents: it.unitCostCents, unitPriceCents: 0, color: null, unit: it.unit,
    };
  });
}
