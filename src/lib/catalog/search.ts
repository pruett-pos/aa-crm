import { can, type Role } from "../auth/roles.ts";
import { materialUnitCostCents } from "../rules.ts";
import type { FamilyEntry, Product } from "../scopes/types.ts";

// Product search: the scope builder, the template editor and Settings > Product catalog all use these rules, so a
// product matches the same way everywhere. The server endpoint narrows with SQL first, then ranks here.

export const SEARCH_MIN_CHARS = 2;
export const SEARCH_DEFAULT_LIMIT = 25;
export const SEARCH_MAX_LIMIT = 50;

/** The fields a search looks in. Anything a product row may or may not carry is optional. */
export type Searchable = Pick<Product, "id" | "sku" | "name" | "active"> & {
  vendorSku?: string | null; category?: string | null; vendor?: string | null; description2?: string | null;
};

/** The words to look for, lower case, or null when the query is shorter than 2 characters. At most 6 words. */
export function parseQuery(q: string | null | undefined): string[] | null {
  const text = (q ?? "").trim().toLowerCase().slice(0, 100);
  if (text.length < SEARCH_MIN_CHARS) return null;
  const terms = text.split(/\s+/).filter(Boolean).slice(0, 6);
  return terms.length ? terms : null;
}

const fieldsOf = (p: Searchable) => [p.name, p.sku, p.vendorSku, p.category, p.vendor, p.description2].map((f) => (f ?? "").toLowerCase());

/** Every word must appear in at least one field (name, SKU, vendor SKU, category, vendor, second description). */
export function matchesProduct(p: Searchable, terms: string[]): boolean {
  const fields = fieldsOf(p);
  return terms.every((t) => fields.some((f) => f.includes(t)));
}

/** Best first: exact SKU or vendor SKU, then SKU starts with the query, then name starts with it, then A to Z by name. */
export function rankProducts<T extends Searchable>(list: T[], terms: string[]): T[] {
  const whole = terms.join(" ");
  const score = (p: T) => {
    const sku = p.sku.toLowerCase(), vsku = (p.vendorSku ?? "").toLowerCase(), name = p.name.toLowerCase();
    if (sku === whole || vsku === whole) return 0;
    if (sku.startsWith(terms[0]) || (vsku && vsku.startsWith(terms[0]))) return 1;
    if (name.startsWith(whole)) return 2;
    if (name.startsWith(terms[0])) return 3;
    return 4;
  };
  return [...list].sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name) || a.sku.localeCompare(b.sku));
}

export function clampLimit(n: unknown): number {
  const v = typeof n === "string" ? parseInt(n, 10) : typeof n === "number" ? n : NaN;
  if (!Number.isFinite(v) || v < 1) return SEARCH_DEFAULT_LIMIT;
  return Math.min(Math.floor(v), SEARCH_MAX_LIMIT);
}

/** Search a list already in memory (Settings > Product catalog, the memory store). */
export function searchProducts<T extends Searchable>(list: T[], q: string, opts: { limit?: number; includeInactive?: boolean } = {}): T[] {
  const terms = parseQuery(q);
  if (!terms) return [];
  const hits = list.filter((p) => (opts.includeInactive || p.active !== false) && matchesProduct(p, terms));
  const ranked = rankProducts(hits, terms);
  return opts.limit === undefined ? ranked : ranked.slice(0, opts.limit);
}

export type SearchResult = {
  /** "family": a product family (any color; the color SKU is picked after signing). Families come first. */
  kind?: "product" | "family";
  /** Families: how many colors (active SKUs) it has. */
  colors?: number;
  id: string; name: string; sku: string; vendorSku: string | null; category: string | null; vendor: string | null;
  unit: string; retailCents: number; specialOrder: boolean; active: boolean;
  /** Only for roles that may see cost. */
  costCents?: number | null;
  builderCents?: number;
};

/** What a search returns to this role: cost fields only for roles that may see scope margin. */
export function searchResultView(p: Product & Searchable, role: Role): SearchResult {
  const base: SearchResult = {
    kind: "product", id: p.id, name: p.name, sku: p.sku, vendorSku: p.vendorSku ?? null, category: p.category ?? null, vendor: p.vendor ?? null,
    unit: p.unit, retailCents: p.retailCents, specialOrder: p.specialOrder, active: p.active !== false,
  };
  if (!can(role, "seeScopeMargin")) return base;
  return { ...base, costCents: p.costCents ?? null, builderCents: materialUnitCostCents(p) };
}

/** Who may search, and who may see products Pruett no longer lists. */
export const SEARCH_ROLES = ["admin", "estimator"] as const satisfies readonly Role[];
export const canSeeInactive = (role: Role) => role === "admin";

/** Product families whose name matches every word, A to Z. Only families that can be used (an active color exists). */
export function searchFamilies(families: readonly FamilyEntry[], terms: string[], role: Role, limit = 10): SearchResult[] {
  return families
    .filter((f) => f.usable && matchesProduct({ id: f.id, sku: "", name: f.name, active: true }, terms))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((f) => {
      const base: SearchResult = {
        kind: "family", colors: f.members.length, id: f.id, name: f.name, sku: "", vendorSku: null, category: null, vendor: null,
        unit: f.unit, retailCents: 0, specialOrder: f.specialOrder, active: true,
      };
      return can(role, "seeScopeMargin") ? { ...base, costCents: f.costCents, builderCents: f.costCents ?? 0 } : base;
    });
}
