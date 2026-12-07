import type { AuthUser } from "../auth/store.ts";
import { DIVISIONS } from "../leads/types.ts";
import type { Division } from "../rules.ts";
import { canWriteScopes } from "../scopes/service.ts";
import { TIERS, type LineKind, type ScopeStore, type Tier } from "../scopes/types.ts";
import { autoSpecProblem, cleanAutoSpec, type QtyMode, type Template, type TemplateLine } from "./templates.ts";

// Saved proposal templates. Company templates (ownerId null) are made and changed by admins and used by admins and
// estimators. A personal template belongs to one person: only they see it and change it; an admin can see it (to promote
// it to a company template) but not change it.

export type TemplateErrorCode = "not_found" | "forbidden" | "invalid_template" | "no_scope" | "contract_signed" | "wrong_trade"
  | "in_use" | "needs_trades" | "needs_choice" | "cannot_add_trade" | "carrier_priced";

export class TemplateError extends Error {
  code: TemplateErrorCode;
  /** The trades the estimator still has to answer for (needs_trades, needs_choice). */
  divisions?: Division[];
  constructor(code: TemplateErrorCode, message?: string, divisions?: Division[]) {
    super(message ?? code);
    this.code = code;
    if (divisions) this.divisions = divisions;
  }
}

export type TemplateLineInput = Omit<TemplateLine, "id">;
export type TemplateInput = {
  name: string;
  division: Division;
  tiered: boolean;
  notes: string | null;
  ballparkDefault: boolean;
  lines: TemplateLineInput[];
};
export type NewTemplate = TemplateInput & { ownerId: string | null; createdBy: string; source: string | null };

export interface TemplateStore {
  /** Every template with its lines (and the owner's name for personal ones). Callers filter with canSeeTemplate. */
  list(): Promise<Template[]>;
  get(id: string): Promise<Template | null>;
  /** Making one the ballpark template takes the flag off any other. */
  create(t: NewTemplate): Promise<Template>;
  /** Replaces the template's fields and all its lines. */
  update(id: string, t: TemplateInput): Promise<Template>;
  remove(id: string): Promise<void>;
  /** Personal to company: owner cleared, who and when recorded. */
  promote(id: string, userId: string, at: Date): Promise<Template>;
  /** The company roofing template the ballpark price on the job page uses, if one is marked. */
  ballparkTemplate(): Promise<Template | null>;
}

// ---------- Who may do what ----------
export const TEMPLATE_ROLES = ["admin", "estimator"] as const;
const usesTemplates = (u: AuthUser) => u.role === "admin" || u.role === "estimator";

export function canSeeTemplate(u: AuthUser, t: Pick<Template, "ownerId">): boolean {
  if (!usesTemplates(u)) return false;
  if (t.ownerId === null) return true;
  return t.ownerId === u.id || u.role === "admin";
}

export function canEditTemplate(u: AuthUser, t: Pick<Template, "ownerId">): boolean {
  if (t.ownerId === null) return u.role === "admin";
  return usesTemplates(u) && t.ownerId === u.id;
}

/** Templates this person may see, company first then personal, A to Z. */
export async function listTemplates(store: TemplateStore, u: AuthUser, filter: { division?: Division } = {}): Promise<Template[]> {
  if (!usesTemplates(u)) throw new TemplateError("forbidden");
  return (await store.list())
    .filter((t) => canSeeTemplate(u, t) && (!filter.division || t.division === filter.division))
    .sort((a, b) => Number(a.ownerId !== null) - Number(b.ownerId !== null) || a.name.localeCompare(b.name));
}

export async function getTemplate(store: TemplateStore, u: AuthUser, id: string): Promise<Template> {
  const t = await store.get(id);
  if (!t || !canSeeTemplate(u, t)) throw new TemplateError("not_found");
  return t;
}

// ---------- Checking what was typed ----------
const MAX_LINES = 200;
const MAX_FIXED_QTY = 100_000;
const MAX_RATE_CENTS = 100_000_000;
const KINDS: LineKind[] = ["material", "labor", "misc"];
const MODES: QtyMode[] = ["measure", "fixed", "site"];

/** Clean and check a template. Throws invalid_template with what is wrong, naming the line. */
export function validateTemplate(
  input: TemplateInput, knownProductIds: ReadonlySet<string>, opts: { company: boolean; knownFamilyIds?: ReadonlySet<string> },
): TemplateInput {
  const bad = (m: string): never => { throw new TemplateError("invalid_template", m); };
  const name = (input.name ?? "").trim().replace(/\s+/g, " ");
  if (name.length < 1 || name.length > 120) bad("The name should be 1 to 120 characters");
  if (!(DIVISIONS as readonly string[]).includes(input.division)) bad("Pick a trade");
  const notes = input.notes?.trim() || null;
  if (notes && notes.length > 2000) bad("The notes are too long");
  const tiered = input.tiered === true;
  const ballparkDefault = input.ballparkDefault === true;
  if (ballparkDefault && (!opts.company || input.division !== "roofing")) bad("Only a company roofing template can be used for the ballpark price");
  if (!Array.isArray(input.lines) || input.lines.length > MAX_LINES) bad("Too many lines");

  const lines = input.lines.map((l, i): TemplateLineInput => {
    const at = (m: string): never => bad(`Line ${i + 1}: ${m}`);
    if (!KINDS.includes(l.kind)) at("unknown line type");
    if (!MODES.includes(l.qtyMode)) at("pick how the quantity is worked out");
    const tier: Tier | null = tiered && l.tier !== null ? ((TIERS as readonly string[]).includes(l.tier) ? l.tier : at("unknown package tier")) : null;
    let productId: string | null = null, familyId: string | null = null, description: string | null = null, unit: string | null = null, unitCostCents: number | null = null;
    if (l.kind === "material" && l.familyId) {
      // A product family (any color): the template never carries a color.
      if (l.productId) at("pick a product or a product family, not both");
      if (!opts.knownFamilyIds?.has(l.familyId)) at("pick a product from the catalog");
      familyId = l.familyId;
    } else if (l.kind === "material") {
      if (!l.productId || !knownProductIds.has(l.productId)) at("pick a product from the catalog");
      productId = l.productId;
    } else {
      description = (l.description ?? "").trim().replace(/\s+/g, " ") || null;
      if (!description || description.length > 200) at("enter a description (up to 200 characters)");
      unit = (l.unit ?? "").trim().toLowerCase() || "ea";
      if (!/^[a-z]{1,8}$/.test(unit)) at("the unit should be 1 to 8 letters, like sq or lf");
      if (typeof l.unitCostCents !== "number" || !Number.isInteger(l.unitCostCents) || l.unitCostCents < 0 || l.unitCostCents > MAX_RATE_CENTS) at("enter a cost rate");
      unitCostCents = l.unitCostCents;
    }
    let auto = null, fixedQty: number | null = null;
    if (l.qtyMode === "measure") {
      const p = autoSpecProblem(l.auto);
      if (p) at(p.charAt(0).toLowerCase() + p.slice(1));
      auto = cleanAutoSpec(l.auto);
    } else if (l.qtyMode === "fixed") {
      if (typeof l.fixedQty !== "number" || !Number.isFinite(l.fixedQty) || l.fixedQty <= 0 || l.fixedQty > MAX_FIXED_QTY) at("enter a quantity above 0");
      fixedQty = Math.round(l.fixedQty! * 100) / 100;
    }
    return { tier, sortOrder: (i + 1) * 10, enabled: l.enabled !== false, kind: l.kind, productId, familyId, description, unit, unitCostCents, qtyMode: l.qtyMode, auto, fixedQty };
  });
  return { name, division: input.division, tiered, notes, ballparkDefault, lines };
}

// ---------- Making and changing ----------
export type AuditFn = (entry: { action: string; entityId: string; summary: string; details?: Record<string, unknown> }) => Promise<void>;
/** The packages that use a template (see package-service.ts); a used template can't be deleted or moved to another trade. */
export type PackagesUsing = { usingTemplate(templateId: string): Promise<{ id: string; name: string; ownerId: string | null }[]> };
type Deps = {
  store: TemplateStore; productIds: () => Promise<ReadonlySet<string>>; audit: AuditFn; packages: PackagesUsing;
  /** Product families a line may point at (none when absent). */
  familyIds?: () => Promise<ReadonlySet<string>>;
};

/** `company`: only admins. Otherwise a personal template for this admin or estimator. */
export async function createTemplate(d: Deps, u: AuthUser, input: TemplateInput, company: boolean, source: string | null = null): Promise<Template> {
  if (!usesTemplates(u) || (company && u.role !== "admin")) throw new TemplateError("forbidden");
  const clean = validateTemplate(input, await d.productIds(), { company, knownFamilyIds: await d.familyIds?.() });
  const t = await d.store.create({ ...clean, ownerId: company ? null : u.id, createdBy: u.id, source });
  await d.audit({ action: "template.created", entityId: t.id, summary: `Created ${company ? "company" : "personal"} template "${t.name}" (${t.division})`, details: { lines: t.lines.length } });
  return t;
}

export async function updateTemplate(d: Deps, u: AuthUser, id: string, input: TemplateInput): Promise<Template> {
  const cur = await getTemplate(d.store, u, id);
  if (!canEditTemplate(u, cur)) throw new TemplateError("forbidden");
  const clean = validateTemplate(input, await d.productIds(), { company: cur.ownerId === null, knownFamilyIds: await d.familyIds?.() });
  if (clean.division !== cur.division) {
    const used = await templateInUseMessage(d.packages, u, id, "trade");
    if (used) throw new TemplateError("in_use", used);
  }
  const t = await d.store.update(id, clean);
  await d.audit({ action: "template.changed", entityId: id, summary: `Changed template "${t.name}"`, details: { lines: t.lines.length, ballparkDefault: t.ballparkDefault } });
  return t;
}

export async function deleteTemplate(d: Deps, u: AuthUser, id: string): Promise<void> {
  const cur = await getTemplate(d.store, u, id);
  if (!canEditTemplate(u, cur)) throw new TemplateError("forbidden");
  const used = await templateInUseMessage(d.packages, u, id, "delete");
  if (used) throw new TemplateError("in_use", used);
  await d.store.remove(id);
  await d.audit({ action: "template.deleted", entityId: id, summary: `Deleted template "${cur.name}"` });
}

/**
 * Why a template can't be deleted (or moved to another trade): the packages that use it, named where this person can see
 * them. Null = no package uses it.
 */
export async function templateInUseMessage(packages: PackagesUsing, u: AuthUser, templateId: string, doing: "delete" | "trade"): Promise<string | null> {
  const using = await packages.usingTemplate(templateId);
  if (using.length === 0) return null;
  const seen = using.filter((p) => canSeeTemplate(u, p)).map((p) => p.name).sort((a, b) => a.localeCompare(b));
  const others = using.length - seen.length;
  const names = [...seen.map((n) => `"${n}"`), ...(others > 0 ? [`${others} other${others === 1 ? "" : "s"}`] : [])];
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const which = using.length === 1 ? "the package" : "the packages";
  return doing === "delete"
    ? `This template is used by ${which} ${list}. Take it out of ${using.length === 1 ? "it" : "them"} first.`
    : `This template is used by ${which} ${list}, so its trade can't change. Take it out of ${using.length === 1 ? "it" : "them"} first.`;
}

/** Admin only: a personal template becomes a company template everyone can use. */
export async function promoteTemplate(d: Deps, u: AuthUser, id: string, now = new Date()): Promise<Template> {
  if (u.role !== "admin") throw new TemplateError("forbidden");
  const cur = await getTemplate(d.store, u, id);
  if (cur.ownerId === null) return cur;
  const t = await d.store.promote(id, u.id, now);
  await d.audit({ action: "template.promoted", entityId: id, summary: `Made "${t.name}" a company template (it was ${cur.ownerName ?? "someone"}'s)`, details: { fromOwnerId: cur.ownerId } });
  return t;
}

/**
 * "Save this scope as my template": the trade's saved packages on this job become one personal template. Lines filled
 * from a template keep their formula (even if the quantity was typed over); every other line keeps its quantity as a
 * fixed quantity. More than one package saved = a tiered template.
 */
export async function saveScopeAsTemplate(
  d: Deps & { scopes: ScopeStore }, u: AuthUser, a: { jobId: string; division: string; name: string },
): Promise<Template> {
  const job = await d.scopes.getJob(a.jobId);
  if (!job) throw new TemplateError("not_found");
  if (!canWriteScopes(u, job)) throw new TemplateError("forbidden");
  if (!job.divisions.includes(a.division as Division)) throw new TemplateError("wrong_trade");
  const scopes = (await d.scopes.listScopes(job.id)).filter((s) => s.division === a.division && s.items.length > 0 && s.pricing !== "carrier")
    .sort((x, y) => TIERS.indexOf(x.tier) - TIERS.indexOf(y.tier));
  if (scopes.length === 0) throw new TemplateError("no_scope", "Save a package for this trade first");
  const tiered = scopes.length > 1;
  const lines: TemplateLineInput[] = scopes.flatMap((s) => s.items.map((i) => ({
    tier: tiered ? s.tier : null, sortOrder: 0, enabled: true, kind: i.kind,
    productId: i.kind === "material" && !i.familyId ? i.productId : null,
    familyId: i.kind === "material" ? i.familyId ?? null : null,
    description: i.kind === "material" ? null : i.description,
    unit: i.kind === "material" ? null : i.unit ?? "ea",
    unitCostCents: i.kind === "material" ? null : i.unitCostCents,
    qtyMode: i.auto ? "measure" as const : "fixed" as const,
    auto: i.auto ?? null,
    fixedQty: i.auto ? null : i.quantity,
  })));
  return createTemplate(d, u, { name: a.name, division: a.division as Division, tiered, notes: null, ballparkDefault: false, lines }, false, "scope");
}
