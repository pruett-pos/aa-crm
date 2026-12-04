import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MemoryCatalogStore } from "../src/lib/catalog/memory-store.ts";
import {
  SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT, canSeeInactive, clampLimit, matchesProduct, parseQuery, rankProducts, searchProducts, searchResultView,
} from "../src/lib/catalog/search.ts";
import type { Product } from "../src/lib/scopes/types.ts";

type P = Product & { vendorSku: string | null; category: string | null; vendor: string | null; description2: string | null };
const prod = (id: string, over: Partial<P> = {}): P => ({
  id, sku: `SKU-${id}`, name: `Product ${id}`, unit: "ea", retailCents: 1000, specialOrder: false, costCents: 700, active: true, source: "pruett",
  vendorSku: null, category: null, vendor: null, description2: null, ...over,
});

const catalog: P[] = [
  prod("1", { sku: "GAF-HDZ-CHAR", name: "GAF Timberline HDZ Charcoal", unit: "bundle", category: "Shingles", vendor: "GAF", vendorSku: "0487180" }),
  prod("2", { sku: "OC-DUR-ONYX", name: "Owens Corning Duration Onyx Black", unit: "bundle", category: "Shingles", vendor: "Owens Corning" }),
  prod("3", { sku: "STARTER-GAF", name: "GAF Pro-Start starter strip", unit: "bundle", category: "Starter", vendor: "GAF" }),
  prod("4", { sku: "DRIP-WHT", name: "Drip edge white 10 ft", unit: "pc", category: "Metal", vendor: "Amerimax", description2: "aluminum" }),
  prod("5", { sku: "OLD-SHG", name: "Discontinued shingle", unit: "bundle", category: "Shingles", vendor: "GAF", active: false }),
];

test("parseQuery: at least 2 characters, lower case words", () => {
  assert.equal(parseQuery(""), null);
  assert.equal(parseQuery(" a "), null);
  assert.equal(parseQuery(null), null);
  assert.deepEqual(parseQuery("  GAF   hdz "), ["gaf", "hdz"]);
  assert.equal(parseQuery("a b c d e f g h")!.length, 6);
});

test("matches name, SKU, vendor SKU, category, vendor and second description, case-insensitive", () => {
  const ids = (q: string) => searchProducts(catalog, q).map((p) => p.id);
  assert.deepEqual(ids("timberline"), ["1"]);           // name
  assert.deepEqual(ids("oc-dur"), ["2"]);               // SKU
  assert.deepEqual(ids("04871"), ["1"]);                // Pruett vendor SKU
  assert.deepEqual(ids("starter").sort(), ["3"]);       // category / name
  assert.deepEqual(ids("amerimax"), ["4"]);             // vendor
  assert.deepEqual(ids("ALUMINUM"), ["4"]);             // second description
});

test("every word must match (in any field)", () => {
  assert.deepEqual(searchProducts(catalog, "gaf shingles").map((p) => p.id), ["1"]);
  assert.deepEqual(searchProducts(catalog, "gaf metal"), []);
  assert.ok(matchesProduct(catalog[0], ["gaf", "charcoal"]));
  assert.ok(!matchesProduct(catalog[0], ["gaf", "onyx"]));
});

test("fewer than 2 characters returns nothing", () => {
  assert.deepEqual(searchProducts(catalog, "g"), []);
  assert.deepEqual(searchProducts(catalog, " "), []);
});

test("ranking: exact SKU first, then SKU prefix, then name prefix", () => {
  const list = [
    prod("a", { sku: "X-1", name: "Gutter guard" }),
    prod("b", { sku: "GUT-5", name: "Aluminum gutter 5 inch" }),
    prod("c", { sku: "GUT", name: "Zinc thing gut" }),
  ];
  assert.deepEqual(rankProducts(list, ["gut"]).map((p) => p.id), ["c", "b", "a"]);
});

test("limit: default 25, at most 50, bad values fall back to the default", () => {
  assert.equal(clampLimit(undefined), SEARCH_DEFAULT_LIMIT);
  assert.equal(clampLimit("abc"), SEARCH_DEFAULT_LIMIT);
  assert.equal(clampLimit("0"), SEARCH_DEFAULT_LIMIT);
  assert.equal(clampLimit("10"), 10);
  assert.equal(clampLimit("500"), SEARCH_MAX_LIMIT);
  const many = Array.from({ length: 80 }, (_, i) => prod(String(i), { name: `Nail coil ${i}` }));
  assert.equal(searchProducts(many, "nail", { limit: clampLimit(undefined) }).length, 25);
});

test("inactive products are hidden unless asked for, and only admins may ask", async () => {
  assert.deepEqual(searchProducts(catalog, "discontinued"), []);
  assert.deepEqual(searchProducts(catalog, "discontinued", { includeInactive: true }).map((p) => p.id), ["5"]);
  assert.equal(canSeeInactive("admin"), true);
  assert.equal(canSeeInactive("estimator"), false);
  const store = new MemoryCatalogStore();
  store.products = catalog.map((p) => ({ ...p }));
  assert.equal((await store.search({ terms: ["shingle"], includeInactive: false, take: 25 })).some((p) => p.id === "5"), false);
  assert.equal((await store.search({ terms: ["shingle"], includeInactive: true, take: 25 })).some((p) => p.id === "5"), true);
  assert.equal((await store.search({ terms: ["gaf"], includeInactive: false, take: 1 })).length, 1);
});

test("cost fields only go to roles that may see scope margin", () => {
  const p = catalog[0];
  const est = searchResultView(p, "estimator");
  assert.equal(est.costCents, 700);
  assert.equal(typeof est.builderCents, "number");
  for (const role of ["csr", "crew_leader", "accounting"] as const) {
    const v = searchResultView(p, role);
    assert.equal("costCents" in v, false, role);
    assert.equal("builderCents" in v, false, role);
    assert.equal(v.retailCents, 1000);
  }
});

test("the search endpoint is limited to admins and estimators, and only admins get inactive products", () => {
  const src = readFileSync(new URL("../src/app/api/products/search/route.ts", import.meta.url), "utf8");
  assert.match(src, /requireRole\(\.\.\.SEARCH_ROLES\)/);
  assert.match(src, /canSeeInactive\(check\.user\.role\)/);
  assert.match(src, /searchResultView\(p, check\.user\.role\)/);
  const search = readFileSync(new URL("../src/lib/catalog/search.ts", import.meta.url), "utf8");
  assert.match(search, /SEARCH_ROLES = \["admin", "estimator"\]/);
});

test("the scope page no longer ships the whole catalog", () => {
  const src = readFileSync(new URL("../src/lib/scopes/load.ts", import.meta.url), "utf8");
  assert.match(src, /catalog\.filter\(\(p\) => allScopes\.some/);
  const builder = readFileSync(new URL("../src/app/jobs/[jobId]/scope/scope-builder.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(builder, /pickProduct/);
  assert.match(builder, /<ProductPicker/);
});
