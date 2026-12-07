import type { Measurements } from "../measurements/types.ts";
import type { Division } from "../rules.ts";
import { TIERS, type FamilyEntry, type LineKind, type Product, type ScopeItemInput, type Tier } from "../scopes/types.ts";

/**
 * Scope templates: the lines a trade's scope usually has, and how each quantity is worked out from the job's measurements.
 * This file is the ONE place quantity formulas live (it replaced the roofing assembly takeoff with the same numbers).
 * These are quantities, not money: every price is worked out by computeScope and rules.ts when the scope is computed.
 *
 * For a job's scope the measurements passed in are always the job's Hover or typed-in record (scope-auto.ts). The only
 * other caller is the ballpark price, which builds a throwaway roof of its own and never saves it anywhere.
 */

// ---------- What a quantity can be measured from ----------
export const MEASURE_KEYS = [
  "roof_squares", "roof_area_sqft", "eaves_ft", "rakes_ft", "eaves_rakes_ft", "ridge_hip_ft", "valleys_ft",
  "flashing_ft", "step_flashing_ft", "ice_water_sqft", "steep_squares", "siding_squares", "gutter_ft",
] as const;
export type MeasureKey = (typeof MEASURE_KEYS)[number];
export const isMeasureKey = (k: unknown): k is MeasureKey => typeof k === "string" && (MEASURE_KEYS as readonly string[]).includes(k);

/** Roofs at or above this rise per 12 are "steep" (pitch-based labor). */
export const STEEP_PITCH_MIN = 8;
/** Width of ice and water shield along eaves and in valleys, in feet. */
export const ICE_WATER_WIDTH_FT = 3;

const round2 = (n: number) => Math.round(n * 100) / 100;
/** Rise per 12 from "8/12" or "6.5/12". */
export const pitchRise = (pitch: string): number | null => {
  const head = pitch.split("/")[0].trim();
  const n = head === "" ? NaN : Number(head);
  return Number.isFinite(n) ? n : null;
};

type MeasureDef = {
  /** Its unit, as shown in the explanation ("28.1 sq"). */
  unit: string;
  /**
   * Area measures give square feet here and are shown in squares: waste is added to the square feet before rounding to
   * squares, exactly as the roof squares have always been worked out. Null = not measured.
   */
  area?: (m: Measurements) => number | null;
  value?: (m: Measurements) => number | null;
};

export const MEASURES: Record<MeasureKey, MeasureDef> = {
  roof_squares:     { unit: "sq", area: (m) => m.roofAreaSqft },
  roof_area_sqft:   { unit: "sq ft", value: (m) => m.roofAreaSqft },
  eaves_ft:         { unit: "ft", value: (m) => m.eavesFt },
  rakes_ft:         { unit: "ft", value: (m) => m.rakesFt },
  eaves_rakes_ft:   { unit: "ft", value: (m) => round2(m.eavesFt + m.rakesFt) },
  ridge_hip_ft:     { unit: "ft", value: (m) => m.ridgesHipsFt },
  valleys_ft:       { unit: "ft", value: (m) => m.valleysFt },
  flashing_ft:      { unit: "ft", value: (m) => m.flashingFt },
  step_flashing_ft: { unit: "ft", value: (m) => m.stepFlashingFt },
  ice_water_sqft:   { unit: "sq ft", value: (m) => round2((m.eavesFt + m.valleysFt) * ICE_WATER_WIDTH_FT) },
  steep_squares:    { unit: "sq", area: (m) => m.pitches.filter((p) => (pitchRise(p.pitch) ?? 0) >= STEEP_PITCH_MIN).reduce((s, p) => s + p.areaSqft, 0) },
  siding_squares:   { unit: "sq", area: (m) => m.sidingAreaSqft },
  // The measurements hold no gutter run; gutters go along the eaves, so this is the eaves length.
  gutter_ft:        { unit: "ft", value: (m) => m.eavesFt },
};

// ---------- One line's formula ----------
export type FactorOp = "per" | "covers";
export type Rounding = "up" | "two_decimals";
/** How an automatic quantity is worked out. Stored on the template line and on the scope line it fills. */
export type AutoSpec = { measureKey: MeasureKey; factor: number; factorOp: FactorOp; wasteBps: number; rounding: Rounding };

export type QtyStatus = "ok" | "needs_measurement" | "enter_on_site" | "not_needed";
export type QtyResult = { quantity: number | null; status: QtyStatus; explain: string };

export const MAX_FACTOR = 100_000;
export const MAX_WASTE_BPS = 5000;

/** Null when the spec is fine, otherwise what is wrong (plain words). Used by template validation and scope saving. */
export function autoSpecProblem(s: unknown): string | null {
  if (!s || typeof s !== "object") return "The formula is missing";
  const a = s as Record<string, unknown>;
  if (!isMeasureKey(a.measureKey)) return "Pick a measurement";
  if (typeof a.factor !== "number" || !Number.isFinite(a.factor) || a.factor <= 0 || a.factor > MAX_FACTOR) return "The factor must be more than zero";
  if (a.factorOp !== "per" && a.factorOp !== "covers") return "Pick times or divided by";
  if (typeof a.wasteBps !== "number" || !Number.isInteger(a.wasteBps) || a.wasteBps < 0 || a.wasteBps > MAX_WASTE_BPS) return "Waste must be between 0% and 50%";
  if (a.rounding !== "up" && a.rounding !== "two_decimals") return "Pick how to round";
  return null;
}

/** A clean copy (drops anything extra a client sent). Throws if the spec is bad. */
export function cleanAutoSpec(s: unknown): AutoSpec {
  const p = autoSpecProblem(s);
  if (p) throw new Error(p);
  const a = s as AutoSpec;
  return { measureKey: a.measureKey, factor: a.factor, factorOp: a.factorOp, wasteBps: a.wasteBps, rounding: a.rounding };
}

const fmt = (n: number) => String(Math.round(n * 100) / 100);
const pctText = (bps: number) => `${fmt(bps / 100)}%`;

/**
 * Work out one quantity. Order: the measurement, plus waste (on square feet for area measures), times (`per`) or divided
 * by (`covers`) the factor, then rounded: `up` to whole selling units (an exact fit is not rounded up) or to 2 decimals.
 * A measurement that is not there gives null and "needs_measurement" (never a guess); a measured zero gives 0 and
 * "not_needed". `unit` is the selling unit, used in the explanation.
 */
export function autoQuantity(spec: AutoSpec, m: Measurements | null, unit: string | null): QtyResult {
  const def = MEASURES[spec.measureKey];
  const waste = spec.wasteBps / 10_000;
  let base: number | null;
  let withWaste: number;
  if (!m) return { quantity: null, status: "needs_measurement", explain: "" };
  if (def.area) {
    const sqft = def.area(m);
    if (sqft === null || !Number.isFinite(sqft)) return { quantity: null, status: "needs_measurement", explain: "" };
    base = Math.round(sqft) / 100;
    withWaste = Math.round(sqft * (1 + waste)) / 100;
  } else {
    base = def.value!(m);
    if (base === null || !Number.isFinite(base)) return { quantity: null, status: "needs_measurement", explain: "" };
    withWaste = round2(base * (1 + waste));
  }
  const wasteText = spec.wasteBps > 0 ? ` + ${pctText(spec.wasteBps)} waste` : "";
  const u = unit?.trim() || "unit";
  if (base <= 0) return { quantity: 0, status: "not_needed", explain: `${fmt(base)} ${def.unit} measured` };
  const raw = spec.factorOp === "per" ? withWaste * spec.factor : withWaste / spec.factor;
  const quantity = spec.rounding === "up" ? Math.ceil(Math.round(raw * 1000) / 1000) : round2(raw);   // the inner round stops 105/105 becoming 2
  const explain = spec.factorOp === "per"
    ? `${fmt(base)} ${def.unit}${spec.factor === 1 ? "" : ` × ${fmt(spec.factor)} ${u}/${def.unit}`}${wasteText} = ${fmt(quantity)}`
    : `${fmt(base)} ${def.unit}${wasteText}${spec.factor === 1 ? "" : ` ÷ ${fmt(spec.factor)} ${def.unit} per ${u}`} = ${fmt(quantity)}`;
  if (quantity <= 0) return { quantity: 0, status: "not_needed", explain };
  return { quantity, status: "ok", explain };
}

// ---------- Templates ----------
export type QtyMode = "measure" | "fixed" | "site";

export type TemplateLine = {
  id?: string;
  /** Null = every tier (or the one tier being filled, for a template without tiers). */
  tier: Tier | null;
  sortOrder: number;
  enabled: boolean;
  kind: LineKind;
  productId: string | null;
  /** A material line may point at a product family (any color) instead of one product. */
  familyId?: string | null;
  /** Labor and other lines. */
  description: string | null;
  unit: string | null;
  unitCostCents: number | null;
  qtyMode: QtyMode;
  /** For qtyMode "measure". */
  auto: AutoSpec | null;
  /** For qtyMode "fixed". */
  fixedQty: number | null;
};

export type Template = {
  id: string;
  name: string;
  division: Division;
  /** Null = a company template. */
  ownerId: string | null;
  ownerName?: string | null;
  tiered: boolean;
  notes: string | null;
  ballparkDefault: boolean;
  source: string | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  promotedBy: string | null;
  promotedAt: Date | null;
  lines: TemplateLine[];
};

/** A line ready for the scope builder: the scope line plus how its quantity came about. Quantity null = left blank. */
export type DraftLine = Omit<ScopeItemInput, "quantity"> & {
  quantity: number | null;
  status: QtyStatus;
  explain: string;
  /** The formula, for lines worked out from a measurement. */
  auto: AutoSpec | null;
};

export type LeftOutReason = "no_product" | "no_rate" | "not_needed";
export type LeftOut = { tier: Tier; label: string; reason: LeftOutReason };
export type AppliedTier = { tier: Tier; title: string; items: DraftLine[] };

const TIER_LABEL: Record<Tier, string> = { good: "Good", better: "Better", best: "Best" };

/**
 * Fill scope lines from a template and the job's measurements (null = none yet: measured lines stay blank and say so).
 * A tiered template fills every tier that has lines; a template without tiers fills `intoTier`. A material line with no
 * usable product, or a labor/other line with no rate, is left out and reported: the CRM never guesses a product or a price.
 * `wasteBps` (ballpark price only) replaces the waste on lines that have some.
 */
export function applyTemplate(
  t: Pick<Template, "tiered" | "lines">, m: Measurements | null, products: Product[],
  opts: { intoTier?: Tier; wasteBps?: number; families?: readonly FamilyEntry[] } = {},
): { tiers: AppliedTier[]; leftOut: LeftOut[] } {
  const byId = new Map(products.filter((p) => p.active !== false).map((p) => [p.id, p]));
  const families = new Map((opts.families ?? []).map((f) => [f.id, f]));
  const allProducts = new Map(products.map((p) => [p.id, p]));
  const tiers: AppliedTier[] = [];
  const leftOut: LeftOut[] = [];
  const targets: Tier[] = t.tiered ? [...TIERS] : [opts.intoTier ?? "good"];
  const ordered = t.lines.filter((l) => l.enabled).sort((a, b) => a.sortOrder - b.sortOrder);

  for (const tier of targets) {
    const lines = ordered.filter((l) => (t.tiered ? l.tier === null || l.tier === tier : true));
    // A tier with only "every tier" lines and no lines of its own is not filled (a template may offer only Good and Best).
    if (t.tiered && !lines.some((l) => l.tier === tier)) continue;
    const items: DraftLine[] = [];
    let firstMaterial: string | null = null;
    for (const l of lines) {
      const label = l.kind === "material"
        ? (l.familyId ? families.get(l.familyId)?.name ?? "Product" : l.productId ? allProducts.get(l.productId)?.name ?? "Product" : "Product")
        : (l.description ?? "Line");
      let unit: string | null = l.unit;
      const base: Omit<DraftLine, "quantity" | "status" | "explain" | "auto"> = { kind: l.kind };
      if (l.kind === "material" && l.familyId) {
        // A product family (any color): usable while at least one color is sold; the color SKU is picked after signing.
        const f = families.get(l.familyId);
        if (!f || !f.usable) { leftOut.push({ tier, label, reason: "no_product" }); continue; }
        Object.assign(base, { familyId: f.id });
        unit = f.unit;
      } else if (l.kind === "material") {
        const p = l.productId ? byId.get(l.productId) : undefined;
        if (!p) { leftOut.push({ tier, label, reason: "no_product" }); continue; }
        Object.assign(base, { productId: p.id });
        unit = p.unit;
      } else {
        if (l.unitCostCents === null || !Number.isInteger(l.unitCostCents) || l.unitCostCents < 0) { leftOut.push({ tier, label, reason: "no_rate" }); continue; }
        Object.assign(base, { description: (l.description ?? "").trim().slice(0, 200), unitCostCents: l.unitCostCents, unit: (l.unit ?? "ea").toLowerCase() });
      }
      let line: DraftLine;
      if (l.qtyMode === "measure" && l.auto) {
        const spec = opts.wasteBps !== undefined && l.auto.wasteBps > 0 ? { ...l.auto, wasteBps: opts.wasteBps } : l.auto;
        const r = autoQuantity(spec, m, unit);
        if (r.status === "not_needed") { leftOut.push({ tier, label, reason: "not_needed" }); continue; }
        line = { ...base, quantity: r.quantity, status: r.status, explain: r.explain, auto: spec };
      } else if (l.qtyMode === "fixed" && l.fixedQty !== null && l.fixedQty > 0) {
        line = { ...base, quantity: l.fixedQty, status: "ok", explain: "", auto: null };
      } else {
        line = { ...base, quantity: null, status: "enter_on_site", explain: "", auto: null };
      }
      if (l.kind === "material" && firstMaterial === null) firstMaterial = label;
      items.push(line);
    }
    if (items.length > 0) tiers.push({ tier, title: firstMaterial ? `${TIER_LABEL[tier]} - ${firstMaterial}` : TIER_LABEL[tier], items });
  }
  return { tiers, leftOut };
}

/** Only fully worked-out lines (for pricing straight away, as the ballpark does): blanks are dropped. */
export function readyItems(items: DraftLine[]): ScopeItemInput[] {
  return items.filter((i) => i.quantity !== null && i.quantity > 0).map(({ status: _s, explain: _e, auto: _a, ...rest }) => {
    void _s; void _e; void _a;
    return { ...rest, quantity: rest.quantity! };
  });
}

// ---------- Refreshing scope lines when the measurements change ----------
export type RefreshItem = { auto?: AutoSpec | null; manual?: boolean; quantity: number; description: string };
export type RefreshChange = { index: number; label: string; from: number; to: number | null; kind: "changed" | "removed" | "missing" };

/**
 * What a refresh does to a scope's lines: automatic lines (not typed over) take the quantity the latest measurements give;
 * a line that is no longer needed (measured zero) is removed; a line whose measurement is now missing keeps its quantity
 * and is reported. Manual and hand-typed lines are never touched. `quantities[i]` null = remove that line.
 */
export function planRefresh(items: RefreshItem[], m: Measurements | null): { quantities: (number | null)[]; changes: RefreshChange[] } {
  const changes: RefreshChange[] = [];
  const quantities = items.map((it, index): number | null => {
    if (!it.auto || it.manual) return it.quantity;
    const r = autoQuantity(it.auto, m, null);
    if (r.status === "needs_measurement") { changes.push({ index, label: it.description, from: it.quantity, to: it.quantity, kind: "missing" }); return it.quantity; }
    if (r.status === "not_needed") { changes.push({ index, label: it.description, from: it.quantity, to: null, kind: "removed" }); return null; }
    if (r.quantity !== it.quantity) changes.push({ index, label: it.description, from: it.quantity, to: r.quantity, kind: "changed" });
    return r.quantity;
  });
  return { quantities, changes };
}
