import { en } from "../../i18n/en.ts";
import type { Division } from "../rules.ts";
import type { ReportTable } from "../reports/types.ts";
import type { StoredScope } from "../scopes/types.ts";
import type { ProductEntry } from "./types.ts";

/**
 * One line of the material list. There is deliberately no price, cost or margin field here, so a crew leader's
 * or supplier's copy can never leak money.
 *
 * A family line ("Malarkey Highlander shingles, any color") shows the exact color SKU the estimator picked after signing:
 * its name and number. Until then it shows the family name and `needsPick` is true.
 */
export type MaterialLine = {
  description: string; sku: string | null; unit: string; color: string | null; quantity: number; specialOrder: boolean; needsPick: boolean;
};
export type MaterialSection = { division: Division; packageTitle: string; lines: MaterialLine[] };
/** `missingPicks`: family lines with no color SKU picked yet (only these block ordering; see material-gate.ts). */
export type MaterialList = { sections: MaterialSection[]; missingPicks: number };

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The material list for a job: from each trade's chosen package, material lines only (labor and other costs
 * are left out), grouped by the SKU (the picked one for a family line) and color within the trade, quantities added up.
 */
export function buildMaterialList(chosen: StoredScope[], products: ProductEntry[], onlyDivisions?: readonly Division[]): MaterialList {
  const byId = new Map(products.map((p) => [p.id, p]));
  const sections: MaterialSection[] = [];
  let missingPicks = 0;
  for (const scope of chosen) {
    if (onlyDivisions && !onlyDivisions.includes(scope.division)) continue;
    const grouped = new Map<string, MaterialLine>();
    for (const item of scope.items) {
      if (item.kind !== "material") continue;
      const familyId = item.familyId ?? null;
      const skuId = familyId ? item.pickedProductId ?? null : item.productId ?? null;
      if (!familyId && !skuId) continue;
      const p = skuId ? byId.get(skuId) : undefined;
      const needsPick = !!familyId && !skuId;
      // Family lines carry no free-text color: the picked SKU is the color.
      const color = familyId ? null : item.color?.trim() || null;
      const key = needsPick ? `f:${familyId}` : `${skuId}|${color ?? ""}`;
      const existing = grouped.get(key);
      if (existing) existing.quantity = round2(existing.quantity + item.quantity);
      else grouped.set(key, {
        description: familyId && p ? p.name : item.description, sku: p?.sku ?? null,
        unit: p?.unit ?? item.unit ?? "ea", color, quantity: round2(item.quantity), needsPick,
        // Before the pick, a family counts as special order if any color it is sold in is (the cautious answer).
        specialOrder: needsPick ? products.some((x) => x.familyId === familyId && x.active !== false && x.specialOrder) : p?.specialOrder ?? false,
      });
    }
    const lines = [...grouped.values()].sort((a, b) => a.description.localeCompare(b.description) || (a.color ?? "").localeCompare(b.color ?? ""));
    missingPicks += lines.filter((l) => l.needsPick).length;
    sections.push({ division: scope.division, packageTitle: scope.title, lines });
  }
  return { sections, missingPicks };
}

/** The list as a plain table, so the screen and the CSV download share one shape (no money columns). */
export function materialTable(list: MaterialList, tradeLabel: (d: string) => string): ReportTable {
  return {
    name: "materials", title: "Material list",
    columns: [
      { key: "trade", label: "Trade", kind: "text" }, { key: "item", label: "Item", kind: "text" }, { key: "sku", label: "SKU", kind: "text" },
      { key: "color", label: "Color", kind: "text" },
      { key: "quantity", label: "Quantity", kind: "int" }, { key: "unit", label: "Unit", kind: "text" }, { key: "special", label: "Special order", kind: "text" },
    ],
    rows: list.sections.flatMap((s) => s.lines.map((l) => ({
      trade: tradeLabel(s.division), item: l.needsPick ? en.production.notPickedYet(l.description) : l.description, sku: l.sku, color: l.color, quantity: l.quantity, unit: l.unit, special: l.specialOrder ? "Yes" : "",
    }))),
  };
}
