import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MemoryCatalogStore, MemoryFamilyStore } from "../src/lib/catalog/memory-store.ts";
import {
  addMembers, createFamily, deleteFamily, familyEntries, familyView, listFamilyViews, removeMembers, splitColor, suggestFamilies,
  updateFamily, validateFamily,
} from "../src/lib/catalog/families.ts";
import { CatalogError } from "../src/lib/catalog/service.ts";
import { searchFamilies } from "../src/lib/catalog/search.ts";
import { computeScope, ScopeInputError } from "../src/lib/scopes/service.ts";
import { applyTemplate, type TemplateLine } from "../src/lib/estimating/templates.ts";
import { validateTemplate, TemplateError, type TemplateInput } from "../src/lib/estimating/template-service.ts";
import { contractSections } from "../src/lib/contracts/sign.ts";
import { contractText } from "../src/lib/contracts/pdf.ts";
import { presentationView } from "../src/lib/contracts/present.ts";
import { priceForTargetMarginCents } from "../src/lib/rules.ts";
import type { Product, StoredScope } from "../src/lib/scopes/types.ts";

// Pruett lists one SKU per color. A family ("Malarkey Highlander shingles") groups them.
const P = (id: string, name: string, retailCents: number, over: Partial<Product> = {}) => ({
  id, sku: id.toUpperCase(), name, unit: "sq", retailCents, costCents: null, specialOrder: false, active: true, source: "pruett",
  description2: null, category: null, vendor: null, vendorSku: null, familyId: null, ...over,
}) as MemoryCatalogStore["products"][number];
function catalog() {
  const c = new MemoryCatalogStore();
  c.products = [
    P("hl-blk", "MALARKEY HIGHLANDER BLACK", 13_500, { costCents: 11_880 }),
    P("hl-sg", "MALARKEY HIGHLANDER STORM GRAY", 14_000, { costCents: 12_320 }),
    P("hl-ww", "MALARKEY HIGHLANDER WEATHERED WOOD", 13_500, { costCents: 11_880 }),
    P("rf-hth", "RIDGEFLEX HEATHER 12\"", 6_000, { unit: "bundle", costCents: 5_280 }),
    P("rf-blk", "RIDGEFLEX BLACK 12\"", 6_000, { unit: "bundle", costCents: 5_280 }),
    P("nails", "COIL NAILS 1-1/4", 4_000, { unit: "box", costCents: 3_520 }),
    P("old", "MALARKEY HIGHLANDER SIENNA", 99_000, { costCents: 90_000, active: false }),
  ];
  const families = new MemoryFamilyStore(c);
  const audits: string[] = [];
  const d = { store: families, audit: async (e: { action: string }) => { audits.push(e.action); } };
  return { c, families, d, audits };
}

// ---------- the admin's catalog screen ----------
test("families: validation of name and unit", () => {
  assert.deepEqual(validateFamily({ name: "  Malarkey   Highlander shingles ", unit: " SQ " }), { name: "Malarkey Highlander shingles", unit: "sq", active: true });
  for (const bad of [{ name: "x", unit: "sq" }, { name: "y".repeat(121), unit: "sq" }, { name: "Ok name", unit: "" }, { name: "Ok name", unit: "sq ft" }, { name: "Ok name", unit: "123" }]) {
    assert.throws(() => validateFamily(bad), CatalogError, JSON.stringify(bad));
  }
});

test("families: create with colors, same unit only, one family per product, names unique ignoring case; all audited", async () => {
  const { c, families, d, audits } = catalog();
  const f = await createFamily(d, { name: "Malarkey Highlander shingles", unit: "sq" }, "adm", ["hl-blk", "hl-sg"]);
  assert.deepEqual(f.members.map((m) => m.id), ["hl-blk", "hl-sg"]);
  assert.equal(c.products.find((p) => p.id === "hl-blk")!.familyId, f.id);
  await assert.rejects(() => createFamily(d, { name: "malarkey highlander SHINGLES", unit: "sq" }, "adm"), CatalogError);
  await assert.rejects(() => addMembers(d, f.id, ["rf-hth"]), /same unit/);                 // sold by the bundle, not the square
  const g = await createFamily(d, { name: "Another shingle", unit: "sq" }, "adm");
  await assert.rejects(() => addMembers(d, g.id, ["hl-blk"]), /another family/);
  await addMembers(d, f.id, ["hl-ww", "old"]);
  assert.equal((await removeMembers(d, f.id, ["hl-ww"])).members.length, 3);
  assert.equal(c.products.find((p) => p.id === "hl-ww")!.familyId, null);
  await assert.rejects(() => updateFamily(d, f.id, { name: "Highlander", unit: "bundle" }), /same unit/);   // its colors are sold by sq
  assert.equal((await updateFamily(d, f.id, { name: "Highlander shingles", unit: "sq" })).name, "Highlander shingles");
  assert.deepEqual((await listFamilyViews(families)).map((x) => x.name), ["Another shingle", "Highlander shingles"]);
  assert.deepEqual(audits, ["catalog.family_created", "catalog.family_created", "catalog.family_members_added", "catalog.family_members_removed", "catalog.family_changed"]);
});

test("families: one a scope or template uses can't be deleted; deleting unlinks its colors", async () => {
  const { c, families, d } = catalog();
  const f = await createFamily(d, { name: "Highlander", unit: "sq" }, "adm", ["hl-blk", "hl-sg"]);
  families.usedFamilyIds.add(f.id);
  await assert.rejects(() => deleteFamily(d, f.id), (e: unknown) => e instanceof CatalogError && e.code === "in_use");
  families.usedFamilyIds.clear();
  await deleteFamily(d, f.id);
  assert.ok(c.products.every((p) => !p.familyId));
  await assert.rejects(() => deleteFamily(d, f.id), (e: unknown) => e instanceof CatalogError && e.code === "not_found");
});

test("families: the price shown is the highest active color's cost; an inactive color is ignored", async () => {
  const { d } = catalog();
  const f = await createFamily(d, { name: "Highlander", unit: "sq" }, "adm", ["hl-blk", "hl-sg", "old"]);
  assert.equal(f.costCents, 12_320);                     // Storm Gray, not the switched-off Sienna at 90,000
  assert.equal(f.activeMembers, 2);
  assert.deepEqual(f.members.map((m) => [m.id, m.unitCostCents, m.active]), [["hl-blk", 11_880, true], ["old", 90_000, false], ["hl-sg", 12_320, true]]);
});

test("suggest: groups names that differ only by a color word (multi-word colors too), same unit, 2+ colors", () => {
  assert.deepEqual(splitColor("MALARKEY HIGHLANDER STORM GRAY"), { base: "MALARKEY HIGHLANDER", color: "STORM GRAY" });
  assert.deepEqual(splitColor("RIDGEFLEX HEATHER 12\""), { base: "RIDGEFLEX 12\"", color: "HEATHER" });
  assert.equal(splitColor("COIL NAILS 1-1/4"), null);
  const { c } = catalog();
  const s = suggestFamilies(c.products);
  assert.deepEqual(s.map((g) => [g.name, g.unit, g.products.map((p) => p.id)]), [
    ["Malarkey Highlander", "sq", ["hl-blk", "hl-sg", "hl-ww"]],      // the inactive Sienna is left out
    ["Ridgeflex 12\"", "bundle", ["rf-blk", "rf-hth"]],
  ]);
  c.products.find((p) => p.id === "hl-blk")!.familyId = "f1";          // already in a family: not suggested again
  assert.deepEqual(suggestFamilies(c.products)[0].products.map((p) => p.id), ["hl-sg", "hl-ww"]);
});

// ---------- search ----------
test("search: families come first, marked as families; only usable ones; cost only for margin roles", async () => {
  const { c, families, d } = catalog();
  await createFamily(d, { name: "Malarkey Highlander shingles", unit: "sq" }, "adm", ["hl-blk", "hl-sg"]);
  await createFamily(d, { name: "Malarkey dead line", unit: "sq" }, "adm", ["old"]);
  const entries = familyEntries(await families.list(), c.products);
  const est = searchFamilies(entries, ["malarkey"], "estimator");
  assert.deepEqual(est.map((r) => [r.kind, r.name, r.colors]), [["family", "Malarkey Highlander shingles", 2]]);   // no active color: not offered
  assert.equal(est[0].costCents, 12_320);
  assert.equal(searchFamilies(entries, ["malarkey"], "csr")[0]?.costCents, undefined);
  const route = readFileSync("src/app/api/products/search/route.ts", "utf8");
  assert.match(route, /families/);
});

// ---------- a scope line that points at a family ----------
const entries = () => {
  const { c } = catalog();
  for (const id of ["hl-blk", "hl-sg", "old"]) c.products.find((p) => p.id === id)!.familyId = "fam";
  return { products: c.products, fams: familyEntries([{ id: "fam", name: "Malarkey Highlander shingles", unit: "sq", active: true }], c.products) };
};

test("scope: a family line costs the highest active color, carries the family name, and never a color", () => {
  const { products, fams } = entries();
  const s = computeScope({
    division: "roofing", tier: "good", title: "Good", targetMarginBps: 4000,
    items: [{ kind: "material", familyId: "fam", quantity: 30, color: "Black" }, { kind: "material", productId: "nails", quantity: 2 }],
  }, products, ["roofing"], fams);
  const [fam, nails] = s.items;
  assert.deepEqual([fam.description, fam.familyId, fam.productId ?? null, fam.color, fam.unit, fam.unitCostCents], ["Malarkey Highlander shingles", "fam", null, null, "sq", 12_320]);
  assert.equal(fam.unitPriceCents, priceForTargetMarginCents(12_320, 4000));         // priced from the highest color, as rules.ts does
  assert.deepEqual([nails.description, nails.productId, nails.unitCostCents], ["COIL NAILS 1-1/4", "nails", 3_520]);   // product lines unchanged
});

test("scope: both or neither of product and family is refused; an unknown or colorless family is refused", () => {
  const { products, fams } = entries();
  const run = (item: Record<string, unknown>, f = fams) =>
    computeScope({ division: "roofing", tier: "good", title: "Good", targetMarginBps: 4000, items: [{ kind: "material", quantity: 1, ...item } as never] }, products, ["roofing"], f);
  assert.throws(() => run({ familyId: "fam", productId: "nails" }), ScopeInputError);
  assert.throws(() => run({}), ScopeInputError);
  assert.throws(() => run({ familyId: "nope" }), ScopeInputError);
  const dead = fams.map((f) => ({ ...f, usable: false, costCents: null }));
  assert.throws(() => run({ familyId: "fam" }, dead), /no color of "Malarkey Highlander shingles" is sold any more/);
});

// ---------- templates ----------
const line = (over: Partial<TemplateLine>): TemplateLine => ({
  tier: null, sortOrder: 10, enabled: true, kind: "material", productId: null, description: null, unit: null, unitCostCents: null,
  qtyMode: "fixed", auto: null, fixedQty: 30, ...over,
});

test("templates: a family line validates and applies with the family's unit; a colorless family is left out", () => {
  const { products, fams } = entries();
  const input: TemplateInput = { name: "Highlander roof", division: "roofing", notes: null, tiered: false, ballparkDefault: false, lines: [line({ familyId: "fam" })] } as TemplateInput;
  const clean = validateTemplate(input, new Set(products.map((p) => p.id)), { company: true, knownFamilyIds: new Set(["fam"]) });
  assert.deepEqual([clean.lines[0].familyId, clean.lines[0].productId], ["fam", null]);
  assert.throws(() => validateTemplate(input, new Set(products.map((p) => p.id)), { company: true, knownFamilyIds: new Set() }), TemplateError);
  const applied = applyTemplate({ tiered: false, lines: clean.lines.map((l, i) => ({ ...l, id: `l${i}` })) }, null, products, { families: fams });
  assert.deepEqual(applied.tiers[0].items.map((i) => [i.familyId, i.productId ?? null, i.quantity]), [["fam", null, 30]]);
  const dead = applyTemplate({ tiered: false, lines: clean.lines.map((l, i) => ({ ...l, id: `l${i}` })) }, null, products, { families: fams.map((f) => ({ ...f, usable: false })) });
  assert.deepEqual(dead.leftOut.map((x) => x.reason), ["no_product"]);
  // Applying then pricing gives the family line, no color
  const s = computeScope({ division: "roofing", tier: "good", title: "Good", targetMarginBps: 4000, items: applied.tiers[0].items.map((i) => ({ ...i, quantity: i.quantity ?? 0 })) }, products, ["roofing"], fams);
  assert.deepEqual([s.items[0].description, s.items[0].color], ["Malarkey Highlander shingles", null]);
});

// ---------- what the customer sees ----------
test("customer: the presentation and the contract show the family name only, never a color, even after the pick", () => {
  const scope: StoredScope = {
    id: "s1", selected: true, division: "roofing", tier: "good", title: "Good roof", targetMarginBps: 4000, costCents: 369_600, saleCents: 616_000, marginBps: 4000,
    items: [
      { id: "i1", kind: "material", sortOrder: 0, productId: null, familyId: "fam", pickedProductId: "hl-sg", description: "Malarkey Highlander shingles",
        quantity: 30, unit: "sq", unitCostCents: 12_320, unitPriceCents: 20_534, color: "Storm Gray" },
      { id: "i2", kind: "material", sortOrder: 1, productId: "trim", description: "Trim coil", quantity: 1, unit: "roll", unitCostCents: 5_000, unitPriceCents: 8_334, color: "White" },
    ],
  };
  const text = contractText({
    jobNumber: 9, customerName: "Test Customer", propertyAddress: "123 Test St", sections: contractSections(["roofing"], new Map([["roofing", scope]])),
    totalCents: 616_000, depositCents: 0, issuedOn: new Date("2026-12-01T12:00:00Z"),
  } as never).lines.join("\n");
  assert.match(text, /Malarkey Highlander shingles - 30 x/);
  assert.ok(!/Storm Gray|STORM|HL-SG/i.test(text), text);
  assert.match(text, /Trim coil \(White\)/);                                    // a plain line keeps its color note
  const view = JSON.stringify(presentationView([scope], [{ division: "roofing", selectedTier: null }]));
  assert.ok(view.includes("Malarkey Highlander shingles") && !/Storm Gray|hl-sg|pickedProductId/i.test(view));
});

test("insurance: a Xactimate-priced package with a family line shows the carrier's lines only, and never a color", () => {
  // Roofing is the carrier's imported Xactimate estimate (pricing "carrier"): the customer sees the carrier's lines; A&A's
  // cost lines, including a family line whose color SKU has been picked, are never on the contract or the presentation.
  const roofing: StoredScope = {
    id: "s1", selected: true, division: "roofing", tier: "good", title: "Insurance estimate", pricing: "carrier",
    targetMarginBps: 0, costCents: 380_000, saleCents: 906_167, marginBps: 5806,
    items: [
      { id: "c1", kind: "carrier", sortOrder: 0, productId: null, description: "Laminated - comp. shingle rfg. - w/out felt",
        quantity: 27.33, unit: "SQ", unitCostCents: 0, unitPriceCents: 33_156, color: null },
      { id: "m1", kind: "material", sortOrder: 1, productId: null, familyId: "fam", pickedProductId: "hl-sg", description: "Malarkey Highlander shingles",
        quantity: 28, unit: "sq", unitCostCents: 12_320, unitPriceCents: 0, color: "Storm Gray" },
      { id: "m2", kind: "material", sortOrder: 2, productId: "nails", description: "COIL NAILS 1-1/4", quantity: 4, unit: "box", unitCostCents: 3_520, unitPriceCents: 0, color: null },
    ],
  };
  // Gutters on the same job is a hand-built (margin-priced) package with its own family line, also picked.
  const gutters: StoredScope = {
    id: "s2", selected: true, division: "gutters", tier: "good", title: "Seamless gutters", pricing: "margin",
    targetMarginBps: 4000, costCents: 60_000, saleCents: 100_000, marginBps: 4000,
    items: [
      { id: "g1", kind: "material", sortOrder: 0, productId: null, familyId: "gfam", pickedProductId: "gut-wht", description: "6 in seamless gutter",
        quantity: 120, unit: "ft", unitCostCents: 500, unitPriceCents: 833, color: "White" },
    ],
  };
  const sections = contractSections(["roofing", "gutters"], new Map([["roofing", roofing], ["gutters", gutters]]));
  assert.deepEqual(sections[0].items, [{ description: "Laminated - comp. shingle rfg. - w/out felt", quantity: 27.33, unitPriceCents: 33_156, color: null }]);
  assert.equal(sections[0].subtotalCents, 906_167);                            // sale = the carrier's RCV
  assert.deepEqual(sections[1].items, [{ description: "6 in seamless gutter", quantity: 120, unitPriceCents: 833, color: null }]);

  const text = contractText({
    jobNumber: 9, customerName: "Test Customer", propertyAddress: "123 Test St", sections,
    totalCents: 1_006_167, depositCents: 0, issuedOn: new Date("2026-12-01T12:00:00Z"),
  } as never).lines.join("\n");
  assert.match(text, /Laminated - comp\. shingle rfg\. - w\/out felt/);
  assert.match(text, /6 in seamless gutter/);
  assert.ok(!/Malarkey|COIL NAILS|Storm Gray|White|hl-sg|gut-wht/i.test(text), text);

  const view = JSON.stringify(presentationView([roofing, gutters], [{ division: "roofing", selectedTier: "good" }, { division: "gutters", selectedTier: "good" }]));
  assert.ok(view.includes("Laminated - comp. shingle rfg.") && view.includes("6 in seamless gutter"), view);
  assert.ok(!/Malarkey|COIL NAILS|Storm Gray|White|hl-sg|gut-wht|pickedProductId/i.test(view), view);
});

// ---------- the routes ----------
test("routes: every product-family route is admin only", () => {
  for (const f of ["route.ts", "[id]/route.ts", "[id]/members/route.ts", "suggest/route.ts"]) {
    const src = readFileSync(`src/app/api/settings/product-families/${f}`, "utf8");
    const calls = src.match(/requireRole\([^)]*\)/g) ?? [];
    assert.ok(calls.length > 0 && calls.every((c) => c === 'requireRole("admin")'), `${f}: ${calls.join(", ")}`);
  }
  const ovr = readFileSync("src/app/api/jobs/[jobId]/material-list/override/route.ts", "utf8");
  assert.deepEqual(ovr.match(/requireRole\([^)]*\)/g), ['requireRole("admin")']);
});

test("familyView: no members means no price", () => {
  assert.equal(familyView({ id: "x", name: "Empty", unit: "sq", active: true }, []).costCents, null);
});
