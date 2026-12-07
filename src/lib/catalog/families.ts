import { familyUnitCostCents, materialUnitCostCents } from "../rules.ts";
import type { FamilyEntry, Product } from "../scopes/types.ts";
import { CatalogError } from "./service.ts";

// Product families: one product in several colors. Pruett lists one SKU per color (MALARKEY HIGHLANDER BLACK,
// HIGHLANDER STORM GRAY, ...); a family ("Malarkey Highlander shingles") groups them so scopes and templates never carry a
// color. Its price is worked out in rules.ts (the highest active member's cost). Membership is products.family_id, which
// the nightly Pruett sync never writes: links survive it and a new SKU joins no family by itself.

export type ProductFamily = { id: string; name: string; unit: string; active: boolean };
export type FamilyInput = { name: string; unit: string; active?: boolean };

export interface FamilyStore {
  list(): Promise<ProductFamily[]>;
  get(id: string): Promise<ProductFamily | null>;
  /** Throws invalid_product when the name is taken (ignoring case). */
  create(f: Required<FamilyInput> & { createdBy: string | null }): Promise<ProductFamily>;
  update(id: string, f: Required<FamilyInput>): Promise<ProductFamily>;
  /** Throws in_use when a scope line or template line points at the family. Its products are unlinked. */
  remove(id: string): Promise<void>;
  /** Link products to a family, or unlink them (familyId null). */
  setFamily(productIds: string[], familyId: string | null): Promise<void>;
  /** Products of the catalog (with familyId). */
  products(): Promise<Product[]>;
}

/** The admin's view of a family: its colors, and the price a scope uses (highest active member cost). */
export type FamilyView = ProductFamily & {
  /** `unitCostCents`: what one unit of this color costs A&A (rules.ts materialUnitCostCents). */
  members: (Pick<Product, "id" | "sku" | "name" | "unit" | "active"> & { unitCostCents: number })[];
  /** What A&A pays per unit when a scope is priced; null when no member is active. */
  costCents: number | null;
  activeMembers: number;
};

export function familyView(f: ProductFamily, products: Product[]): FamilyView {
  const members = products.filter((p) => p.familyId === f.id).sort((a, b) => a.name.localeCompare(b.name));
  return {
    ...f,
    members: members.map((p) => ({ id: p.id, sku: p.sku, name: p.name, unit: p.unit, active: p.active !== false, unitCostCents: materialUnitCostCents(p) })),
    costCents: familyUnitCostCents(members),
    activeMembers: members.filter((p) => p.active !== false).length,
  };
}

/** What scope pricing needs for each family (see computeScope). A family with no active member can't be used. */
export function familyEntries(families: ProductFamily[], products: Product[]): FamilyEntry[] {
  return families.map((f) => {
    const members = products.filter((p) => p.familyId === f.id);
    const active = members.filter((p) => p.active !== false);
    const costCents = familyUnitCostCents(members);
    return {
      id: f.id, name: f.name, unit: f.unit, costCents,
      usable: f.active && costCents !== null,
      // Conservative: if any color is special order, the deposit treats the line as special order.
      specialOrder: active.some((p) => p.specialOrder),
      members: active.map((p) => ({ id: p.id, sku: p.sku, name: p.name })).sort((a, b) => a.name.localeCompare(b.name)),
    };
  });
}

// ---------- Checking what the admin typed ----------
export function validateFamily(input: FamilyInput): Required<FamilyInput> {
  const bad = (m: string): never => { throw new CatalogError("invalid_product", m); };
  const name = (input.name ?? "").trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 120) bad("The name should be 2 to 120 characters");
  const unit = (input.unit ?? "").trim().toLowerCase();
  if (!/^[a-z]{1,8}$/.test(unit)) bad("The unit should be 1 to 8 letters, like sq, bundle, roll, ea or lf");
  return { name, unit, active: input.active !== false };
}

// ---------- Changes (admin only: the routes check the role) ----------
export type FamilyAudit = (e: { action: string; entityId: string; summary: string; details?: Record<string, unknown> }) => Promise<void>;
type Deps = { store: FamilyStore; audit: FamilyAudit };

export async function createFamily(d: Deps, input: FamilyInput, createdBy: string | null, productIds: string[] = []): Promise<FamilyView> {
  const clean = validateFamily(input);
  if (productIds.length > 0) checkMembers(clean.unit, await d.store.products(), productIds, null);
  const f = await d.store.create({ ...clean, createdBy });
  if (productIds.length > 0) await d.store.setFamily(productIds, f.id);
  await d.audit({ action: "catalog.family_created", entityId: f.id, summary: `Created product family "${f.name}"`, details: { products: productIds.length } });
  return familyView(f, await d.store.products());
}

export async function updateFamily(d: Deps, id: string, input: FamilyInput): Promise<FamilyView> {
  const cur = await d.store.get(id);
  if (!cur) throw new CatalogError("not_found");
  const clean = validateFamily({ ...input, active: input.active ?? cur.active });
  const products = await d.store.products();
  if (products.some((p) => p.familyId === id && p.unit !== clean.unit)) {
    throw new CatalogError("invalid_product", "All colors must use the same unit: change the unit of its products first");
  }
  const f = await d.store.update(id, clean);
  await d.audit({ action: "catalog.family_changed", entityId: id, summary: `Changed product family "${f.name}"` });
  return familyView(f, products);
}

export async function deleteFamily(d: Deps, id: string): Promise<void> {
  const cur = await d.store.get(id);
  if (!cur) throw new CatalogError("not_found");
  await d.store.remove(id);
  await d.audit({ action: "catalog.family_deleted", entityId: id, summary: `Deleted product family "${cur.name}"` });
}

/** Products may join only with the family's unit, and only if they are in no other family. */
function checkMembers(unit: string, products: Product[], ids: string[], familyId: string | null) {
  const byId = new Map(products.map((p) => [p.id, p]));
  for (const id of ids) {
    const p = byId.get(id);
    if (!p) throw new CatalogError("not_found", "One of the products no longer exists");
    if (p.unit !== unit) throw new CatalogError("invalid_product", `All colors must use the same unit: "${p.name}" is sold by ${p.unit}, the family by ${unit}`);
    if (p.familyId && p.familyId !== familyId) throw new CatalogError("invalid_product", `"${p.name}" is already in another family: take it out there first`);
  }
}

export async function addMembers(d: Deps, id: string, productIds: string[]): Promise<FamilyView> {
  const f = await d.store.get(id);
  if (!f) throw new CatalogError("not_found");
  const ids = [...new Set(productIds)];
  checkMembers(f.unit, await d.store.products(), ids, id);
  await d.store.setFamily(ids, id);
  await d.audit({ action: "catalog.family_members_added", entityId: id, summary: `Added ${ids.length} product(s) to "${f.name}"`, details: { productIds: ids } });
  return familyView(f, await d.store.products());
}

export async function removeMembers(d: Deps, id: string, productIds: string[]): Promise<FamilyView> {
  const f = await d.store.get(id);
  if (!f) throw new CatalogError("not_found");
  const products = await d.store.products();
  const ids = [...new Set(productIds)].filter((x) => products.some((p) => p.id === x && p.familyId === id));
  if (ids.length > 0) await d.store.setFamily(ids, null);
  await d.audit({ action: "catalog.family_members_removed", entityId: id, summary: `Took ${ids.length} product(s) out of "${f.name}"`, details: { productIds: ids } });
  return familyView(f, await d.store.products());
}

export async function listFamilyViews(store: FamilyStore): Promise<FamilyView[]> {
  const products = await store.products();
  return (await store.list()).map((f) => familyView(f, products)).sort((a, b) => a.name.localeCompare(b.name));
}

// ---------- Suggest: products whose names differ only by a color word ----------
/**
 * Color words and phrases as Pruett writes them (single and multi-word). Longer phrases are tried first, so "STORM GRAY"
 * goes as one color. Add to this list when a brand's colors aren't recognised.
 */
export const COLOR_WORDS: readonly string[] = [
  "STORM GRAY", "STORM GREY", "MIDNIGHT BLACK", "BLACK OAK", "NATURAL WOOD", "WEATHERED WOOD", "ANTIQUE BROWN", "ONYX BLACK",
  "PEWTER GRAY", "ESTATE GRAY", "GRANITE GRAY", "HUNTER GREEN", "HARBOR BLUE", "MISSION BROWN", "ROYAL BROWN", "MUSKET BROWN",
  "DARK BRONZE", "BURNT SIENNA", "DESERT TAN", "SLATE GRAY", "COLONIAL SLATE", "GEORGETOWN GRAY", "OYSTER GRAY", "DUAL BLACK",
  "DUAL BROWN", "DUAL GRAY", "SIERRA GRAY", "SILVER BIRCH", "MOIRE BLACK", "TEAK", "DRIFTWOOD", "BARKWOOD", "HICKORY",
  "SHAKEWOOD", "WEATHERWOOD", "SADDLEWOOD", "COBBLESTONE", "CHESTNUT", "HEATHER", "PEWTER", "CHARCOAL", "SLATE", "ONYX",
  "BLACK", "WHITE", "GRAY", "GREY", "BROWN", "RED", "GREEN", "BLUE", "TAN", "BEIGE", "CREAM", "IVORY", "SAND", "CLAY",
  "BRONZE", "COPPER", "SILVER", "ALMOND", "LINEN", "KHAKI", "WICKER", "SANDSTONE", "MUSKET", "WHEAT",
];
const COLOR_TOKENS = [...COLOR_WORDS].map((c) => c.split(" ")).sort((a, b) => b.length - a.length);

/** The name with its color words taken out (upper case), and the color it had. Null when no color word was found. */
export function splitColor(name: string): { base: string; color: string } | null {
  const tokens = name.toUpperCase().replace(/[,]/g, " ").split(/\s+/).filter(Boolean);
  const kept: string[] = [], color: string[] = [];
  for (let i = 0; i < tokens.length;) {
    const hit = COLOR_TOKENS.find((c) => c.every((w, k) => tokens[i + k] === w));
    if (hit) { color.push(...hit); i += hit.length; } else { kept.push(tokens[i]); i++; }
  }
  if (color.length === 0 || kept.length === 0) return null;
  return { base: kept.join(" "), color: color.join(" ") };
}

export type FamilySuggestion = { name: string; unit: string; products: { id: string; sku: string; name: string; color: string }[] };

/**
 * Groups of active products not yet in a family whose names are the same once color words are taken out, sold by the
 * same unit, with at least two different colors. A suggestion only: the admin names and creates the family.
 */
export function suggestFamilies(products: Product[]): FamilySuggestion[] {
  const groups = new Map<string, { base: string; unit: string; items: FamilySuggestion["products"] }>();
  for (const p of products) {
    if (p.active === false || p.familyId) continue;
    const s = splitColor(p.name);
    if (!s) continue;
    const key = `${s.base}|${p.unit}`;
    const g = groups.get(key) ?? { base: s.base, unit: p.unit, items: [] };
    g.items.push({ id: p.id, sku: p.sku, name: p.name, color: s.color });
    groups.set(key, g);
  }
  const title = (s: string) => s.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());
  return [...groups.values()]
    .filter((g) => new Set(g.items.map((i) => i.color)).size >= 2)
    .map((g) => ({ name: title(g.base), unit: g.unit, products: g.items.sort((a, b) => a.name.localeCompare(b.name)) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

