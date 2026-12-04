// FROZEN COPY of the roofing assembly takeoff as it was before templates replaced it (src/lib/estimating/roofing.ts and
// assemblies.ts at migration 028). Tests use it as the oracle: the migrated company "Roofing" template must give the
// same quantities. Do not change these formulas; they are the "before" picture.
import { squares, squaresWithWaste } from "../../src/lib/measurements/parse.ts";
import type { Measurements } from "../../src/lib/measurements/types.ts";
import { TIERS, type Product, type ScopeItemInput, type Tier } from "../../src/lib/scopes/types.ts";
import type { TemplateLine } from "../../src/lib/estimating/templates.ts";

/**
 * Roofing takeoff: from a roof's measurements to the quantities to order and to do.
 * These are quantities, not money (prices come from the catalog and the margin rules when the scope is computed),
 * so they live here and not in rules.ts. Every formula and every coverage figure is in this one file.
 *
 * The coverage numbers are COMMON RULES OF THUMB, not A&A's own. An admin sets the real ones per package in the
 * assembly settings; a blank coverage there falls back to these.
 */

export const MATERIAL_ROLES = ["shingles", "starter", "ridge_cap", "underlayment", "ice_water", "drip_edge", "nails"] as const;
export type MaterialRole = (typeof MATERIAL_ROLES)[number];
export const LABOR_ROLES = ["tear_off", "install_shingles", "ridge_cap_labor", "valley_labor", "steep_labor"] as const;
export type LaborRole = (typeof LABOR_ROLES)[number];
export type RoofingRole = MaterialRole | LaborRole;

export const isMaterialRole = (r: string): r is MaterialRole => (MATERIAL_ROLES as readonly string[]).includes(r);
export const isLaborRole = (r: string): r is LaborRole => (LABOR_ROLES as readonly string[]).includes(r);

/** What each material role is measured against, in plain words (shown in settings). */
export const MATERIAL_BASIS: Record<MaterialRole, { basis: string; per: string; defaultCoverage: number }> = {
  shingles:     { basis: "roofing squares with waste", per: "square", defaultCoverage: 1 },
  starter:      { basis: "eaves + rakes (ft)", per: "bundle (ft)", defaultCoverage: 105 },
  ridge_cap:    { basis: "ridges + hips (ft)", per: "bundle (ft)", defaultCoverage: 33 },
  underlayment: { basis: "roofing squares with waste", per: "roll (squares)", defaultCoverage: 10 },
  ice_water:    { basis: "3 ft along eaves and valleys (sq ft)", per: "roll (sq ft)", defaultCoverage: 200 },
  drip_edge:    { basis: "eaves + rakes (ft)", per: "piece (ft)", defaultCoverage: 10 },
  nails:        { basis: "roofing squares with waste", per: "box (squares)", defaultCoverage: 1.5 },
};

export const LABOR_BASIS: Record<LaborRole, { basis: string; unit: "sq" | "lf"; label: string }> = {
  tear_off:         { basis: "roofing squares", unit: "sq", label: "Tear off existing roof" },
  install_shingles: { basis: "roofing squares", unit: "sq", label: "Install shingles" },
  ridge_cap_labor:  { basis: "ridges + hips (ft)", unit: "lf", label: "Install ridge and hip cap" },
  valley_labor:     { basis: "valleys (ft)", unit: "lf", label: "Install valleys" },
  steep_labor:      { basis: "squares at 8/12 or steeper", unit: "sq", label: "Steep roof labor" },
};

/** Roofs at or above this rise per 12 are "steep" and get the steep labor line. */
export const STEEP_PITCH_MIN = 8;
/** Width of ice and water shield along eaves and in valleys, in feet. */
export const ICE_WATER_WIDTH_FT = 3;

export type Basis = {
  squares: number;            // measured roof squares, no waste
  wasteSquares: number;       // with the waste allowance
  eavesRakesFt: number;
  ridgeHipFt: number;
  valleyFt: number;
  iceWaterSqft: number;
  steepSquares: number;
};

const round2 = (n: number) => Math.round(n * 100) / 100;
/** Rise per 12 from "8/12" or "6.5/12". */
export const pitchRise = (pitch: string): number | null => {
  const head = pitch.split("/")[0].trim();
  const n = head === "" ? NaN : Number(head);
  return Number.isFinite(n) ? n : null;
};

/** The numbers every roofing quantity is worked out from. */
export function takeoffBasis(m: Measurements, wastePct: number): Basis {
  const steepArea = m.pitches.filter((p) => (pitchRise(p.pitch) ?? 0) >= STEEP_PITCH_MIN).reduce((s, p) => s + p.areaSqft, 0);
  return {
    squares: squares(m.roofAreaSqft),
    wasteSquares: squaresWithWaste(m.roofAreaSqft, wastePct),
    eavesRakesFt: round2(m.eavesFt + m.rakesFt),
    ridgeHipFt: m.ridgesHipsFt,
    valleyFt: m.valleysFt,
    iceWaterSqft: round2((m.eavesFt + m.valleysFt) * ICE_WATER_WIDTH_FT),
    steepSquares: squares(steepArea),
  };
}

const MATERIAL_INPUT: Record<MaterialRole, (b: Basis) => number> = {
  shingles: (b) => b.wasteSquares, starter: (b) => b.eavesRakesFt, ridge_cap: (b) => b.ridgeHipFt, underlayment: (b) => b.wasteSquares,
  ice_water: (b) => b.iceWaterSqft, drip_edge: (b) => b.eavesRakesFt, nails: (b) => b.wasteSquares,
};

/** Whole units to buy: the basis divided by what one unit covers, rounded UP (you can't buy part of a bundle). */
export function materialQuantity(role: MaterialRole, b: Basis, coverage: number | null | undefined): number {
  const per = coverage && coverage > 0 ? coverage : MATERIAL_BASIS[role].defaultCoverage;
  const need = MATERIAL_INPUT[role](b);
  if (need <= 0) return 0;
  return Math.ceil(Math.round((need / per) * 1000) / 1000);          // the inner round stops 105/105 from becoming 2
}

const LABOR_INPUT: Record<LaborRole, (b: Basis) => number> = {
  tear_off: (b) => b.squares, install_shingles: (b) => b.squares, ridge_cap_labor: (b) => b.ridgeHipFt, valley_labor: (b) => b.valleyFt, steep_labor: (b) => b.steepSquares,
};

/** Labor is paid on what is measured: squares to two decimals, linear feet rounded up to a whole foot. */
export function laborQuantity(role: LaborRole, b: Basis): number {
  const n = LABOR_INPUT[role](b);
  if (n <= 0) return 0;
  return LABOR_BASIS[role].unit === "sq" ? round2(n) : Math.ceil(Math.round(n * 10) / 10);
}

/** One row of the roofing assembly settings: what fills a role in a package tier. */
export type AssemblyLine = {
  tier: Tier;
  role: string;
  kind: "material" | "labor";
  productId: string | null;
  description: string | null;
  unit: string | null;
  coverage: number | null;
  unitCostCents: number | null;
  sortOrder: number;
  enabled: boolean;
};

export type SkipReason = "no_product" | "no_rate" | "not_needed" | "unknown_role" | "bad_line";
export type SkippedLine = { tier: Tier; role: string; reason: SkipReason };
export type BuiltTier = { tier: Tier; title: string; items: ScopeItemInput[] };

const TIER_LABEL: Record<Tier, string> = { good: "Good", better: "Better", best: "Best" };

/**
 * Turn measurements and the assembly settings into a scope draft for each package tier. A role with no product, or a labor
 * line with no rate, is left out and reported: the estimator fills it in, and the CRM never guesses a product or a price.
 * Quantities come from the takeoff; prices are not decided here (computeScope prices every line on the server).
 */
export function buildRoofingTiers(a: { measurements: Measurements; wastePct: number; lines: AssemblyLine[]; products: Product[] }): { tiers: BuiltTier[]; skipped: SkippedLine[] } {
  const basis = takeoffBasis(a.measurements, a.wastePct);
  const byId = new Map(a.products.map((p) => [p.id, p]));
  const tiers: BuiltTier[] = [];
  const skipped: SkippedLine[] = [];

  for (const tier of TIERS) {
    const items: ScopeItemInput[] = [];
    let shingleName: string | null = null;
    const lines = a.lines.filter((l) => l.tier === tier && l.enabled).sort((x, y) => x.sortOrder - y.sortOrder || x.role.localeCompare(y.role));
    for (const l of lines) {
      if (l.kind === "material") {
        if (!isMaterialRole(l.role)) { skipped.push({ tier, role: l.role, reason: "unknown_role" }); continue; }
        const product = l.productId ? byId.get(l.productId) : undefined;
        if (!product) { skipped.push({ tier, role: l.role, reason: "no_product" }); continue; }
        const quantity = materialQuantity(l.role, basis, l.coverage);
        if (quantity <= 0) { skipped.push({ tier, role: l.role, reason: "not_needed" }); continue; }
        if (l.role === "shingles") shingleName = product.name;
        items.push({ kind: "material", productId: product.id, quantity });
      } else if (l.kind === "labor") {
        if (!isLaborRole(l.role)) { skipped.push({ tier, role: l.role, reason: "unknown_role" }); continue; }
        if (l.unitCostCents === null || !Number.isInteger(l.unitCostCents) || l.unitCostCents < 0) { skipped.push({ tier, role: l.role, reason: "no_rate" }); continue; }
        const quantity = laborQuantity(l.role, basis);
        if (quantity <= 0) { skipped.push({ tier, role: l.role, reason: "not_needed" }); continue; }
        items.push({
          kind: "labor", description: (l.description?.trim() || LABOR_BASIS[l.role].label).slice(0, 200), quantity, unitCostCents: l.unitCostCents,
          unit: (l.unit?.trim() || LABOR_BASIS[l.role].unit).toLowerCase(),
        });
      } else {
        skipped.push({ tier, role: l.role, reason: "bad_line" });
      }
    }
    if (items.length > 0) tiers.push({ tier, title: shingleName ? `${TIER_LABEL[tier]} - ${shingleName}` : TIER_LABEL[tier], items });
  }
  return { tiers, skipped };
}

// ---------- What migration 029 does, in TypeScript (tests/templates-db.test.ts checks the SQL gives the same lines) ----------
const MEASURE_OF: Record<string, TemplateLine["auto"] extends infer A ? A extends { measureKey: infer K } ? K : never : never> = {
  shingles: "roof_squares", underlayment: "roof_squares", nails: "roof_squares", starter: "eaves_rakes_ft", drip_edge: "eaves_rakes_ft",
  ridge_cap: "ridge_hip_ft", ice_water: "ice_water_sqft", tear_off: "roof_squares", install_shingles: "roof_squares",
  ridge_cap_labor: "ridge_hip_ft", valley_labor: "valleys_ft", steep_labor: "steep_squares",
};

export function migrateAssemblyLines(lines: AssemblyLine[]): TemplateLine[] {
  const out: TemplateLine[] = [];
  for (const tier of TIERS) {
    const rows = lines.filter((l) => l.tier === tier && MEASURE_OF[l.role] && l.kind === (isLaborRole(l.role) ? "labor" : "material"))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.role.localeCompare(b.role));
    rows.forEach((l, i) => {
      const labor = isLaborRole(l.role);
      out.push({
        tier, sortOrder: (i + 1) * 10, enabled: l.enabled, kind: labor ? "labor" : "material",
        productId: labor ? null : l.productId,
        description: labor ? (l.description?.trim() || LABOR_BASIS[l.role as LaborRole].label) : null,
        unit: labor ? (l.unit?.trim().toLowerCase() || LABOR_BASIS[l.role as LaborRole].unit) : null,
        unitCostCents: labor ? l.unitCostCents : null,
        qtyMode: "measure",
        auto: {
          measureKey: MEASURE_OF[l.role],
          factor: labor ? 1 : (l.coverage ?? MATERIAL_BASIS[l.role as MaterialRole].defaultCoverage),
          factorOp: labor ? "per" : "covers",
          wasteBps: ["shingles", "underlayment", "nails"].includes(l.role) ? 1000 : 0,
          rounding: ["tear_off", "install_shingles", "steep_labor"].includes(l.role) ? "two_decimals" : "up",
        },
        fixedQty: null,
      });
    });
  }
  return out;
}

export const templateFromAssembly = (lines: AssemblyLine[]) => ({ tiered: true, lines: migrateAssemblyLines(lines) });
