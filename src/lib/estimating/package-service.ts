import { en } from "../../i18n/en.ts";
import type { AuthUser } from "../auth/store.ts";
import { DIVISIONS } from "../leads/types.ts";
import type { Division } from "../rules.ts";
import { TemplateError, canEditTemplate, canSeeTemplate, type AuditFn, type TemplateStore } from "./template-service.ts";

// Combined template packages: one pick fills several trades. A package holds no lines, quantities or prices; it only
// points at existing per-trade templates, at most one per trade. The same rules as templates: company packages (ownerId
// null) are made and changed by admins; admins and estimators make personal ones; an admin can promote one to company.

export type PackageItem = { templateId: string; templateName: string; division: Division; tiered: boolean; templateOwnerId: string | null };
export type TemplatePackage = {
  id: string;
  name: string;
  notes: string | null;
  /** Null = a company package. */
  ownerId: string | null;
  ownerName?: string | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  promotedBy: string | null;
  promotedAt: Date | null;
  /** In the standard trade order. */
  items: PackageItem[];
};

export type PackageInput = { name: string; notes: string | null; templateIds: string[] };
/** What the store keeps: each template with its trade (copied from the template, so one-per-trade holds in the database). */
export type PackageData = { name: string; notes: string | null; items: { templateId: string; division: Division }[] };
export type NewPackage = PackageData & { ownerId: string | null; createdBy: string };

export interface PackageStore {
  list(): Promise<TemplatePackage[]>;
  get(id: string): Promise<TemplatePackage | null>;
  create(p: NewPackage): Promise<TemplatePackage>;
  /** Replaces the name, notes and every item. */
  update(id: string, p: PackageData): Promise<TemplatePackage>;
  remove(id: string): Promise<void>;
  promote(id: string, userId: string, at: Date): Promise<TemplatePackage>;
  /** Packages (any owner) that use this template. */
  usingTemplate(templateId: string): Promise<{ id: string; name: string; ownerId: string | null }[]>;
}

/** Trades a package fills, in the standard order. */
export const packageDivisions = (p: Pick<TemplatePackage, "items">): Division[] =>
  DIVISIONS.filter((d) => p.items.some((i) => i.division === d));

export const sortItems = <T extends { division: Division }>(items: T[]): T[] =>
  [...items].sort((a, b) => DIVISIONS.indexOf(a.division) - DIVISIONS.indexOf(b.division));

// Same visibility and edit rules as templates.
export const canSeePackage = canSeeTemplate;
export const canEditPackage = canEditTemplate;
const usesPackages = (u: AuthUser) => u.role === "admin" || u.role === "estimator";

export async function listPackages(store: PackageStore, u: AuthUser): Promise<TemplatePackage[]> {
  if (!usesPackages(u)) throw new TemplateError("forbidden");
  return (await store.list())
    .filter((p) => canSeePackage(u, p))
    .sort((a, b) => Number(a.ownerId !== null) - Number(b.ownerId !== null) || a.name.localeCompare(b.name));
}

export async function getPackage(store: PackageStore, u: AuthUser, id: string): Promise<TemplatePackage> {
  if (!usesPackages(u)) throw new TemplateError("forbidden");
  const p = await store.get(id);
  if (!p || !canSeePackage(u, p)) throw new TemplateError("not_found");
  return p;
}

// ---------- Checking what was picked ----------
const tradeName = (d: string) => ((en.leads.divisionNames as Record<string, string>)[d] ?? d).toLowerCase();

/**
 * Clean and check a package. Each template must exist, be one this person can see, and be for the trade it is filed
 * under; at most one template per trade. A company package may use company templates only (others can't see personal ones).
 * `divisionOf` (optional) is the trade each template was picked for in the form: a template filed under the wrong trade is refused.
 */
export async function validatePackage(
  templates: Pick<TemplateStore, "get">, u: AuthUser, input: PackageInput & { divisionOf?: Record<string, string> }, opts: { company: boolean },
): Promise<PackageData> {
  const bad = (m: string): never => { throw new TemplateError("invalid_template", m); };
  const name = (input.name ?? "").trim().replace(/\s+/g, " ");
  if (name.length < 1 || name.length > 120) bad("The name should be 1 to 120 characters");
  const notes = input.notes?.trim() || null;
  if (notes && notes.length > 2000) bad("The notes are too long");
  const ids = Array.isArray(input.templateIds) ? [...new Set(input.templateIds)] : [];
  if (ids.length === 0) bad("Pick a template for at least one trade");
  if (ids.length > DIVISIONS.length) bad("Pick only one template per trade");

  const items: PackageData["items"] = [];
  for (const id of ids) {
    const t = await templates.get(id);
    if (!t || !canSeeTemplate(u, t)) bad("One of the templates no longer exists");
    const tpl = t!;
    const filed = input.divisionOf?.[id];
    if (filed !== undefined && filed !== tpl.division) bad(`"${tpl.name}" is a ${tradeName(tpl.division)} template, not ${tradeName(filed)}`);
    if (items.some((i) => i.division === tpl.division)) bad(`Pick only one template per trade (two are for ${tradeName(tpl.division)})`);
    if (opts.company && tpl.ownerId !== null) bad(`A company package can only use company templates: "${tpl.name}" is a personal template`);
    items.push({ templateId: tpl.id, division: tpl.division });
  }
  return { name, notes, items: sortItems(items) };
}

// ---------- Making and changing ----------
export type PackageDeps = { packages: PackageStore; templates: TemplateStore; audit: AuditFn };
const tradesOf = (p: TemplatePackage) => packageDivisions(p).map(tradeName).join(", ");

/** `company`: only admins. Otherwise a personal package for this admin or estimator. */
export async function createPackage(
  d: PackageDeps, u: AuthUser, input: PackageInput & { divisionOf?: Record<string, string> }, company: boolean,
): Promise<TemplatePackage> {
  if (!usesPackages(u) || (company && u.role !== "admin")) throw new TemplateError("forbidden");
  const clean = await validatePackage(d.templates, u, input, { company });
  const p = await d.packages.create({ ...clean, ownerId: company ? null : u.id, createdBy: u.id });
  await d.audit({ action: "package.created", entityId: p.id, summary: `Created ${company ? "company" : "personal"} package "${p.name}" (${tradesOf(p)})` });
  return p;
}

export async function updatePackage(
  d: PackageDeps, u: AuthUser, id: string, input: PackageInput & { divisionOf?: Record<string, string> },
): Promise<TemplatePackage> {
  const cur = await getPackage(d.packages, u, id);
  if (!canEditPackage(u, cur)) throw new TemplateError("forbidden");
  const clean = await validatePackage(d.templates, u, input, { company: cur.ownerId === null });
  const p = await d.packages.update(id, clean);
  await d.audit({ action: "package.changed", entityId: id, summary: `Changed package "${p.name}" (${tradesOf(p)})` });
  return p;
}

export async function deletePackage(d: PackageDeps, u: AuthUser, id: string): Promise<void> {
  const cur = await getPackage(d.packages, u, id);
  if (!canEditPackage(u, cur)) throw new TemplateError("forbidden");
  await d.packages.remove(id);
  await d.audit({ action: "package.deleted", entityId: id, summary: `Deleted package "${cur.name}"` });
}

/** Admin only: a personal package becomes a company package. Refused while any of its templates is still personal. */
export async function promotePackage(d: PackageDeps, u: AuthUser, id: string, now = new Date()): Promise<TemplatePackage> {
  if (u.role !== "admin") throw new TemplateError("forbidden");
  const cur = await getPackage(d.packages, u, id);
  if (cur.ownerId === null) return cur;
  const personal = cur.items.filter((i) => i.templateOwnerId !== null).map((i) => `"${i.templateName}"`);
  if (personal.length > 0) {
    throw new TemplateError("invalid_template", `Make these templates company templates first: ${personal.join(", ")}`);
  }
  const p = await d.packages.promote(id, u.id, now);
  await d.audit({ action: "package.promoted", entityId: id, summary: `Made "${p.name}" a company package (it was ${cur.ownerName ?? "someone"}'s)`, details: { fromOwnerId: cur.ownerId } });
  return p;
}
