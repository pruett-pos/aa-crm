import type { AuthUser } from "../auth/store.ts";
import type { MeasurementRecord, MeasurementStore, Measurements } from "../measurements/types.ts";
import type { Division } from "../rules.ts";
import { ScopeInputError, canWriteScopes, computeScope } from "../scopes/service.ts";
import type { FamilyEntry, Product, ScopeItemInput, ScopeStore, Tier } from "../scopes/types.ts";
import { TemplateError, getTemplate, type TemplateStore } from "./template-service.ts";
import { applyTemplate, autoQuantity, planRefresh, type AppliedTier, type LeftOut, type RefreshChange } from "./templates.ts";
import { getPackage, type PackageStore } from "./package-service.ts";

// Filling a job's scope from a template, and keeping its automatic quantities in step with the measurements.
// Measurements here ALWAYS come from the job's MeasurementStore (Hover or typed in): the newest record, or none.
// Prices are never worked out here: computeScope does that when the scope is saved.

export type ScopeAutoDeps = {
  scopes: ScopeStore;
  measurements: Pick<MeasurementStore, "list">;
  templates: TemplateStore;
  contracts: {
    hasSignedContract(jobId: string): Promise<boolean>;
    clearSelectionIfSelected(jobId: string, division: Division, tier: Tier): Promise<void>;
  };
};

/** The newest Hover or typed-in measurements for the job, or null. Never anything else. */
export async function jobMeasurements(deps: Pick<ScopeAutoDeps, "measurements">, jobId: string): Promise<MeasurementRecord | null> {
  return (await deps.measurements.list(jobId))[0] ?? null;
}

async function writableJob(deps: ScopeAutoDeps, user: AuthUser, jobId: string) {
  const job = await deps.scopes.getJob(jobId);
  if (!job) throw new TemplateError("not_found");
  if (!canWriteScopes(user, job)) throw new TemplateError("forbidden");
  if (await deps.contracts.hasSignedContract(job.id)) throw new TemplateError("contract_signed");
  return job;
}

export type FillResult = {
  template: { id: string; name: string; tiered: boolean };
  /** Which measurements the quantities came from; null = none yet (measured lines are blank). */
  measurements: { id: string; source: MeasurementRecord["source"]; createdAt: Date } | null;
  tiers: AppliedTier[];
  leftOut: LeftOut[];
  /**
   * Tiers of this trade that are the carrier's Xactimate estimate (insurance jobs). They are never filled: the template's
   * lines for them are dropped, and the carrier package changes only by importing a revised estimate.
   */
  carrierKept: Tier[];
  /** The products the lines use (for the builder's live preview, which prices with the same computeScope). */
  products: Pick<Product, "id" | "name" | "unit" | "specialOrder" | "retailCents" | "costCents" | "active">[];
  /** The product families the lines use (any color), for the same preview. */
  families: FamilyEntry[];
};

/** "Start from template": the lines to add to the builder. Nothing is saved. */
export async function fillFromTemplate(
  deps: ScopeAutoDeps, user: AuthUser, a: { jobId: string; templateId: string; division: string; tier: Tier },
): Promise<FillResult> {
  const job = await writableJob(deps, user, a.jobId);
  const r = await fillTrade(deps, user, job, a);
  if (r.tiers.length === 0 && r.carrierKept.length > 0) {
    throw new TemplateError("carrier_priced", "This is the carrier's Xactimate estimate. Import a revised estimate to change it.");
  }
  return r;
}

/** Fill one trade of a writable job from a template, leaving carrier-priced tiers out. */
async function fillTrade(
  deps: ScopeAutoDeps, user: AuthUser, job: Awaited<ReturnType<typeof writableJob>>,
  a: { templateId: string; division: string; tier: Tier },
): Promise<FillResult> {
  if (!job.divisions.includes(a.division as Division)) throw new TemplateError("wrong_trade");
  const t = await getTemplate(deps.templates, user, a.templateId);
  if (t.division !== a.division) throw new TemplateError("wrong_trade", "That template is for another trade");
  const m = await jobMeasurements(deps, job.id);
  const products = await deps.scopes.listProducts();
  const families = await deps.scopes.listFamilies();
  const applied = applyTemplate(t, m, products, { intoTier: a.tier, families });
  const carrier = new Set((await deps.scopes.listScopes(job.id))
    .filter((s) => s.division === a.division && s.pricing === "carrier").map((s) => s.tier));
  const tiers = applied.tiers.filter((x) => !carrier.has(x.tier));
  const leftOut = applied.leftOut.filter((x) => !carrier.has(x.tier));
  const carrierKept = applied.tiers.filter((x) => carrier.has(x.tier)).map((x) => x.tier);
  const usedFamilies = new Set(tiers.flatMap((x) => x.items.map((i) => i.familyId).filter(Boolean)));
  const used = new Set(tiers.flatMap((x) => x.items.map((i) => i.productId).filter(Boolean)));
  return {
    template: { id: t.id, name: t.name, tiered: t.tiered },
    measurements: m ? { id: m.id, source: m.source, createdAt: m.createdAt } : null,
    tiers, leftOut, carrierKept,
    products: products.filter((p) => used.has(p.id)).map((p) => ({ id: p.id, name: p.name, unit: p.unit, specialOrder: p.specialOrder, retailCents: p.retailCents, costCents: p.costCents ?? null, active: p.active !== false })),
    families: families.filter((f) => usedFamilies.has(f.id)),
  };
}

/**
 * Before a scope is saved: every automatic line the estimator did not type over gets its quantity worked out again on the
 * server from the newest measurements (the client's number is not trusted). A line that can't be worked out is refused.
 */
export function recomputeAutoItems(items: ScopeItemInput[], m: Measurements | null): ScopeItemInput[] {
  return items.map((it, i) => {
    if (!it.auto || it.manual) return it;
    const r = autoQuantity(it.auto, m, null);
    if (r.status === "needs_measurement") throw new ScopeInputError(`Line ${i + 1} needs a measurement: type a quantity or remove the line`);
    if (r.status === "not_needed") throw new ScopeInputError(`Line ${i + 1} isn't needed with these measurements: type a quantity or remove the line`);
    return { ...it, quantity: r.quantity! };
  });
}

export type RefreshResult = { changes: (RefreshChange & { division: Division; tier: Tier })[]; scopesChanged: number };

/**
 * "Update quantities": every package on the job takes the newest measurements for its automatic lines. Manual lines are
 * kept. Each changed package goes through computeScope (all are computed before any is saved), and a changed package the
 * customer had picked loses that choice, exactly as editing it by hand would.
 */
export async function refreshQuantities(deps: ScopeAutoDeps, user: AuthUser, jobId: string): Promise<RefreshResult> {
  const job = await writableJob(deps, user, jobId);
  const m = await jobMeasurements(deps, job.id);
  const products = await deps.scopes.listProducts();
  const families = await deps.scopes.listFamilies();
  const out: RefreshResult["changes"] = [];
  const toSave = [];
  for (const s of await deps.scopes.listScopes(job.id)) {
    // A carrier-priced (Xactimate) scope takes its quantities from the carrier, never from measurements.
    if (s.pricing === "carrier") continue;
    const { quantities, changes } = planRefresh(s.items, m);
    out.push(...changes.map((c) => ({ ...c, division: s.division, tier: s.tier })));
    if (!changes.some((c) => c.kind !== "missing")) continue;
    const items: ScopeItemInput[] = s.items.flatMap((i, idx) => quantities[idx] === null ? [] : [{
      kind: i.kind, quantity: quantities[idx]!, auto: i.auto ?? null, manual: i.manual === true,
      ...(i.color ? { color: i.color } : {}),
      ...(i.kind === "material" ? (i.familyId ? { familyId: i.familyId } : { productId: i.productId ?? undefined }) : { description: i.description, unitCostCents: i.unitCostCents, unit: i.unit ?? undefined }),
    }]);
    try {
      toSave.push(computeScope({ division: s.division, tier: s.tier, title: s.title, targetMarginBps: s.targetMarginBps, items }, products, job.divisions, families));
    } catch (e) {
      if (e instanceof ScopeInputError) throw new TemplateError("invalid_template", `${s.division} ${s.tier}: ${e.message}`);
      throw e;
    }
  }
  for (const scope of toSave) {
    await deps.scopes.saveScope(job.id, scope);
    await deps.contracts.clearSelectionIfSelected(job.id, scope.division, scope.tier);
  }
  return { changes: out, scopesChanged: toSave.length };
}

// ---------- Start from package ----------
export type PackageFillDeps = ScopeAutoDeps & {
  packages: PackageStore;
  /** Add a trade to the job (the same rules as "Add a trade"). Only called for trades the estimator confirmed. */
  addTrade(jobId: string, division: Division): Promise<void>;
};

export type PackageChoice = "replace" | "skip";
export type PackageTrade = {
  division: Division;
  templateName: string;
  action: "filled" | "skipped";
  /** The builder replaces (rather than adds to) the lines of the tiers this fills. */
  replace: boolean;
  result: FillResult | null;
};
export type PackageTradeSummary = {
  division: Division;
  action: "filled" | "skipped";
  added: boolean;
  linesAdded: number;
  tiers: Tier[];
  leftOut: LeftOut[];
  /** Tiers not filled because they are the carrier's Xactimate estimate. */
  carrierKept: Tier[];
  /** Lines kept with a blank quantity: measured lines with no measurement yet, and "enter on site" lines. */
  needsMeasurement: number;
  enterOnSite: number;
};
export type PackageFillResult = {
  package: { id: string; name: string };
  addedDivisions: Division[];
  trades: PackageTrade[];
  summary: PackageTradeSummary[];
};

/** One summary for the whole package: per trade, the lines added and anything left out. */
export function packageSummary(trades: PackageTrade[], added: Division[] = []): PackageTradeSummary[] {
  return trades.map((t) => {
    const items = t.result?.tiers.flatMap((x) => x.items) ?? [];
    return {
      division: t.division, action: t.action, added: added.includes(t.division),
      linesAdded: items.length,
      tiers: t.result?.tiers.map((x) => x.tier) ?? [],
      leftOut: t.result?.leftOut ?? [],
      carrierKept: t.result?.carrierKept ?? [],
      needsMeasurement: items.filter((i) => i.status === "needs_measurement").length,
      enterOnSite: items.filter((i) => i.status === "enter_on_site").length,
    };
  });
}

/**
 * "Start from package": every trade the package covers is filled by fillFromTemplate, exactly as if the estimator had
 * picked that trade's template. Nothing is saved except trades the estimator confirmed adding to the job.
 *  - A trade the job doesn't list needs an answer: in `addDivisions` (add it) or choice "skip". Otherwise needs_trades.
 *  - A trade with saved scope lines needs "replace" or "skip". Otherwise needs_choice.
 * Every question is checked before anything is written.
 */
export async function fillFromPackage(
  deps: PackageFillDeps, user: AuthUser,
  a: { jobId: string; packageId: string; tier: Tier; choices?: Partial<Record<string, PackageChoice>>; addDivisions?: string[] },
): Promise<PackageFillResult> {
  const job = await writableJob(deps, user, a.jobId);
  const pkg = await getPackage(deps.packages, user, a.packageId);
  const choices = a.choices ?? {};
  const confirm = new Set(a.addDivisions ?? []);

  const missing = pkg.items.map((i) => i.division).filter((d) => !job.divisions.includes(d));
  const unanswered = missing.filter((d) => !confirm.has(d) && choices[d] !== "skip");
  if (unanswered.length > 0) throw new TemplateError("needs_trades", "Confirm adding these trades to the job, or skip them", unanswered);
  const toAdd = missing.filter((d) => confirm.has(d) && choices[d] !== "skip");

  const withLines = new Set((await deps.scopes.listScopes(job.id)).filter((s) => s.items.length > 0).map((s) => s.division));
  const undecided = pkg.items.map((i) => i.division).filter((d) => withLines.has(d) && choices[d] !== "replace" && choices[d] !== "skip");
  if (undecided.length > 0) throw new TemplateError("needs_choice", "These trades already have scope lines: replace them or skip the trade", undecided);

  for (const d of toAdd) {
    try {
      await deps.addTrade(job.id, d);
    } catch (e) {
      throw new TemplateError("cannot_add_trade", e instanceof Error && e.message && e.message !== "already_signed" ? e.message : "That trade can't be added to this job", [d]);
    }
  }

  const trades: PackageTrade[] = [];
  for (const item of pkg.items) {
    const d = item.division;
    const skip = choices[d] === "skip" || (missing.includes(d) && !toAdd.includes(d));
    if (skip) {
      trades.push({ division: d, templateName: item.templateName, action: "skipped", replace: false, result: null });
      continue;
    }
    const result = await fillTrade(deps, user, job, { templateId: item.templateId, division: d, tier: a.tier });
    // Every tier it would fill is the carrier's estimate: nothing to fill, the trade is skipped (the summary says why).
    const action = result.tiers.length === 0 && result.carrierKept.length > 0 ? "skipped" : "filled";
    trades.push({ division: d, templateName: item.templateName, action, replace: action === "filled" && choices[d] === "replace", result });
  }
  return { package: { id: pkg.id, name: pkg.name }, addedDivisions: toAdd, trades, summary: packageSummary(trades, toAdd) };
}
