import {
  SCOPE_MAX_TARGET_MARGIN_BPS, materialUnitCostCents, priceForTargetMarginCents,
  scopeTotals, scopeCommissionRateBps, STAGES, type Division,
} from "../rules.ts";
import { can, type Role } from "../auth/roles.ts";
import type { AuthUser } from "../auth/store.ts";
import {
  TIERS, type ComputedItem, type ComputedScope, type FamilyEntry, type JobAccess, type Product,
  type ScopeInput, type StoredScope,
} from "./types.ts";
import { autoSpecProblem, cleanAutoSpec, type AutoSpec } from "../estimating/templates.ts";

export class ScopeInputError extends Error {}

/** A unit like sq, lf, ea, hr: 1 to 8 letters. Missing means "ea". */
function cleanUnit(raw: string | undefined, lineIndex: number): string {
  const u = (raw ?? "").trim().toLowerCase();
  if (u === "") return "ea";
  if (!/^[a-z]{1,8}$/.test(u)) throw new ScopeInputError(`Line ${lineIndex + 1}: the unit should be 1 to 8 letters, like sq or lf`);
  return u;
}

const MAX_ITEMS = 200;
const MAX_QUANTITY = 100_000;
const MAX_UNIT_COST_CENTS = 100_000_000; // $1M per unit is surely a typo

/**
 * Validate the estimator's input and compute every price on the server.
 * Materials cost the Pruett Builder price; customer price comes from the target margin.
 */
export function computeScope(input: ScopeInput, catalog: Product[], jobDivisions: readonly Division[], families: readonly FamilyEntry[] = []): ComputedScope {
  if (!(TIERS as readonly string[]).includes(input.tier)) throw new ScopeInputError("Unknown package tier");
  if (!jobDivisions.includes(input.division)) throw new ScopeInputError("That trade isn't on this job");
  if (!input.title.trim()) throw new ScopeInputError("Title is required");
  if (
    !Number.isInteger(input.targetMarginBps) ||
    input.targetMarginBps < 0 || input.targetMarginBps > SCOPE_MAX_TARGET_MARGIN_BPS
  ) throw new ScopeInputError("Target margin must be between 0% and 95%");
  if (input.items.length > MAX_ITEMS) throw new ScopeInputError("Too many lines");

  const byId = new Map(catalog.map((p) => [p.id, p]));
  const familyById = new Map(families.map((f) => [f.id, f]));
  const items: ComputedItem[] = input.items.map((it, i) => {
    if (!(it.quantity > 0) || it.quantity > MAX_QUANTITY) throw new ScopeInputError(`Line ${i + 1}: quantity must be above 0`);
    let unitCostCents: number;
    let description: string;
    let productId: string | null = null;
    let familyId: string | null = null;
    let unit: string | null = null;
    if (it.kind === "material" && it.familyId) {
      // A product family: the customer's scope names the product without a color; priced at the dearest active color.
      if (it.productId) throw new ScopeInputError(`Line ${i + 1}: pick a product or a product family, not both`);
      const f = familyById.get(it.familyId);
      if (!f) throw new ScopeInputError(`Line ${i + 1}: pick a product from the catalog`);
      if (!f.usable || f.costCents === null) throw new ScopeInputError(`Line ${i + 1}: no color of "${f.name}" is sold any more`);
      familyId = f.id;
      description = f.name;
      unitCostCents = f.costCents;
      unit = f.unit;
    } else if (it.kind === "material") {
      const p = it.productId ? byId.get(it.productId) : undefined;
      if (!p) throw new ScopeInputError(`Line ${i + 1}: pick a product from the catalog`);
      productId = p.id;
      description = p.name;
      unitCostCents = materialUnitCostCents(p);
    } else if (it.kind === "labor" || it.kind === "misc") {
      description = (it.description ?? "").trim();
      if (!description) throw new ScopeInputError(`Line ${i + 1}: description is required`);
      const c = it.unitCostCents;
      if (c === undefined || !Number.isInteger(c) || c < 0 || c > MAX_UNIT_COST_CENTS) {
        throw new ScopeInputError(`Line ${i + 1}: enter a cost`);
      }
      unitCostCents = c;
      unit = cleanUnit(it.unit, i);
    } else {
      throw new ScopeInputError(`Line ${i + 1}: unknown line type`);
    }
    let auto: AutoSpec | null = null;
    if (it.auto) {
      const problem = autoSpecProblem(it.auto);
      if (problem) throw new ScopeInputError(`Line ${i + 1}: ${problem}`);
      auto = cleanAutoSpec(it.auto);
    }
    return {
      kind: it.kind, sortOrder: i, productId, ...(familyId ? { familyId } : {}), description,
      quantity: it.quantity, unitCostCents,
      unitPriceCents: priceForTargetMarginCents(unitCostCents, input.targetMarginBps),
      // A family line never carries a color: the exact color SKU is picked after signing.
      color: familyId ? null : it.color?.trim() || null, unit,
      auto, manual: auto !== null && it.manual === true,
    };
  });

  const totals = scopeTotals(items);
  return {
    division: input.division, tier: input.tier, title: input.title.trim(), targetMarginBps: input.targetMarginBps,
    items, ...totals,
  };
}

/**
 * The lines the customer sees. For a carrier-priced (Xactimate) scope these are the carrier's lines only; its material and
 * labor lines are A&A's cost and carry no price. For every other scope, all lines.
 */
export function customerLines<T extends { kind: string }>(scope: { pricing?: "margin" | "carrier"; items: T[] }): T[] {
  return scope.pricing === "carrier" ? scope.items.filter((i) => i.kind === "carrier") : scope.items;
}

// ---------- Access ----------
const CONTRACT_INDEX = STAGES.indexOf("contract_signed");

/** Admins, and the estimator who owns the job. */
export function canWriteScopes(user: AuthUser, job: JobAccess): boolean {
  if (user.role === "admin") return true;
  return user.role === "estimator" && job.estimatorId === user.id;
}

/**
 * Read access: admin; the job's estimator; and a Production Manager for their
 * division's jobs from contract onward (SPEC section 1).
 */
export function canReadScopes(user: AuthUser, job: JobAccess, managerIds: string[]): boolean {
  if (canWriteScopes(user, job)) return true;
  if (user.role !== "production_manager") return false;
  const manages = job.productionManagerId === user.id || managerIds.includes(user.id);
  const stageIndex = STAGES.indexOf(job.stage as (typeof STAGES)[number]);
  return manages && stageIndex >= CONTRACT_INDEX;
}

// ---------- Response shaping ----------
export type ScopeView = {
  id: string;
  division: Division;
  selected: boolean;
  tier: ComputedScope["tier"];
  title: string;
  /** "carrier": an imported Xactimate estimate (read-only in the builder). */
  pricing: "margin" | "carrier";
  items: {
    kind: ComputedItem["kind"]; description: string; quantity: number;
    unitPriceCents: number; color: string | null; productId: string | null; unit: string | null;
    /** A product family line (any color): the color SKU is picked after signing. */
    familyId: string | null;
    unitCostCents?: number;
    /** Lines filled from a template: the formula, and whether the quantity was typed over. No money here. */
    auto: AutoSpec | null; manual: boolean;
  }[];
  saleCents: number;
  // Present only for roles that may see margin (never on the customer PDF).
  targetMarginBps?: number;
  costCents?: number;
  marginBps?: number;
  // Present only for the job's own estimator, or roles that see all commissions.
  commissionRateBps?: number;
};

export function toView(
  scope: StoredScope, role: Role, opts: { isOwnJobEstimator: boolean; estimatorOwnTruck: boolean },
): ScopeView {
  const showMargin = can(role, "seeScopeMargin");
  const showCommission =
    can(role, "seeAllCommissions") ||
    (can(role, "seeOwnCommissions") && opts.isOwnJobEstimator) ||
    role === "admin";
  const view: ScopeView = {
    id: scope.id, division: scope.division, selected: scope.selected, tier: scope.tier, title: scope.title, saleCents: scope.saleCents,
    pricing: scope.pricing ?? "margin",
    // People who may not see cost see only the customer's lines (a carrier scope's cost lines are A&A's cost).
    items: (showMargin ? scope.items : customerLines(scope)).map((i) => ({
      kind: i.kind, description: i.description, quantity: i.quantity,
      unitPriceCents: i.unitPriceCents, color: i.color, productId: i.productId, unit: i.unit ?? null, familyId: i.familyId ?? null,
      auto: i.auto ?? null, manual: i.manual === true,
      ...(showMargin ? { unitCostCents: i.unitCostCents } : {}),
    })),
  };
  if (showMargin) {
    view.targetMarginBps = scope.targetMarginBps;
    view.costCents = scope.costCents;
    view.marginBps = scope.marginBps;
  }
  if (showCommission) {
    view.commissionRateBps = scopeCommissionRateBps(scope, opts.estimatorOwnTruck);
  }
  return view;
}
