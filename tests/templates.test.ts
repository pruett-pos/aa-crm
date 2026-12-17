import { test } from "node:test";
import assert from "node:assert/strict";
import type { Measurements } from "../src/lib/measurements/types.ts";
import type { Product, Tier } from "../src/lib/scopes/types.ts";
import type { AuthUser } from "../src/lib/auth/store.ts";
import type { Role } from "../src/lib/auth/roles.ts";
import { computeScope } from "../src/lib/scopes/service.ts";
import { MemoryScopeStore } from "../src/lib/scopes/memory-store.ts";
import {
  MEASURES, MEASURE_KEYS, STEEP_PITCH_MIN, applyTemplate, autoQuantity, autoSpecProblem, pitchRise, readyItems,
  type AutoSpec, type TemplateLine,
} from "../src/lib/estimating/templates.ts";
import {
  TemplateError, canEditTemplate, canSeeTemplate, createTemplate, deleteTemplate, getTemplate, listTemplates, promoteTemplate,
  saveScopeAsTemplate, updateTemplate, validateTemplate, type TemplateInput, type TemplateLineInput,
} from "../src/lib/estimating/template-service.ts";
import { MemoryTemplateStore } from "../src/lib/estimating/template-memory-store.ts";
import { buildRoofingTiers, templateFromAssembly, type AssemblyLine } from "./helpers/old-assemblies.ts";

/** The same roof as the measurements tests: 2,437 sq ft, 14 facets. */
const roof = (over: Partial<Measurements> = {}): Measurements => ({
  roofAreaSqft: 2437, facets: 14,
  pitches: [{ pitch: "6/12", areaSqft: 1800, percent: 73.9 }, { pitch: "8/12", areaSqft: 637, percent: 26.1 }],
  ridgesHipsFt: 126.5, valleysFt: 48.2, rakesFt: 88, eavesFt: 152.3, flashingFt: 20, stepFlashingFt: 31.7, sidingAreaSqft: null, ...over,
});
const spec = (measureKey: AutoSpec["measureKey"], over: Partial<AutoSpec> = {}): AutoSpec => ({ measureKey, factor: 1, factorOp: "per", wasteBps: 0, rounding: "up", ...over });
const q = (s: AutoSpec, m: Measurements | null = roof(), unit = "bundle") => autoQuantity(s, m, unit);

// ---------- what each measurement gives ----------
test("measurements: every basis the measurements model holds", () => {
  const m = roof({ sidingAreaSqft: 3150 });
  const v = (k: AutoSpec["measureKey"]) => q(spec(k, { rounding: "two_decimals" }), m).quantity;
  assert.equal(v("roof_squares"), 24.37);
  assert.equal(v("roof_area_sqft"), 2437);
  assert.equal(v("eaves_ft"), 152.3);
  assert.equal(v("rakes_ft"), 88);
  assert.equal(v("eaves_rakes_ft"), 240.3);
  assert.equal(v("ridge_hip_ft"), 126.5);
  assert.equal(v("valleys_ft"), 48.2);
  assert.equal(v("flashing_ft"), 20);
  assert.equal(v("step_flashing_ft"), 31.7);
  assert.equal(v("ice_water_sqft"), 601.5);       // (152.3 + 48.2) ft x 3 ft wide
  assert.equal(v("steep_squares"), 6.37);         // the 8/12 part: pitch-based labor
  assert.equal(v("siding_squares"), 31.5);
  assert.equal(v("gutter_ft"), 152.3);            // no gutter run in the model: the eaves
  assert.equal(MEASURE_KEYS.length, Object.keys(MEASURES).length);
});

test("pitch: steep means 8/12 or more; odd strings count as not steep", () => {
  assert.equal(STEEP_PITCH_MIN, 8);
  assert.deepEqual(["8/12", "6.5/12", "12/12", "abc", ""].map(pitchRise), [8, 6.5, 12, null, null]);
  const steep = (pitch: string) => q(spec("steep_squares", { rounding: "two_decimals" }), roof({ pitches: [{ pitch, areaSqft: 1000, percent: 100 }] })).quantity;
  assert.deepEqual(["7/12", "7.9/12", "8/12", "12/12", "weird"].map(steep), [0, 0, 10, 10, 0]);
  assert.equal(q(spec("steep_squares"), roof({ pitches: [{ pitch: "7/12", areaSqft: 1000, percent: 100 }] })).status, "not_needed");
  assert.equal(q(spec("steep_squares"), roof({ pitches: [] })).quantity, 0);
});

// ---------- the formula ----------
test("per: measurement times the factor plus waste, rounded up to whole selling units", () => {
  const r = q(spec("roof_squares", { factor: 3, wasteBps: 1000 }), roof({ roofAreaSqft: 2810 }));
  assert.equal(r.quantity, 93);                                    // 28.1 sq x 3 = 84.3, + 10% = 92.73 -> 93
  assert.equal(r.status, "ok");
  assert.equal(r.explain, "28.1 sq × 3 bundle/sq + 10% waste = 93");
});

test("covers: measurement divided by what one unit covers; an exact fit is not rounded up", () => {
  assert.equal(q(spec("ridge_hip_ft", { factor: 33, factorOp: "covers" }), roof({ ridgesHipsFt: 99 })).quantity, 3);
  assert.equal(q(spec("ridge_hip_ft", { factor: 33, factorOp: "covers" }), roof({ ridgesHipsFt: 99.1 })).quantity, 4);
  assert.equal(q(spec("eaves_rakes_ft", { factor: 105, factorOp: "covers" }), roof({ eavesFt: 60, rakesFt: 45 })).quantity, 1);   // 105/105, not 2
  assert.equal(q(spec("eaves_rakes_ft", { factor: 105, factorOp: "covers" })).explain, "240.3 ft ÷ 105 ft per bundle = 3");
});

test("waste: added to square feet for area measures (like the roof squares always were), to the length for others", () => {
  assert.equal(q(spec("roof_squares", { wasteBps: 1000, rounding: "two_decimals" })).quantity, 26.81);   // round(2437 x 1.1) / 100
  assert.equal(q(spec("roof_squares", { wasteBps: 2000, rounding: "two_decimals" })).quantity, 29.24);
  assert.equal(q(spec("eaves_ft", { wasteBps: 1000, rounding: "two_decimals" })).quantity, 167.53);
  assert.equal(q(spec("roof_squares", { wasteBps: 0, rounding: "two_decimals" })).quantity, 24.37);
});

test("rounding: two decimals for labor on measured area", () => {
  const r = q(spec("roof_squares", { rounding: "two_decimals" }), roof(), "sq");
  assert.equal(r.quantity, 24.37);
  assert.equal(r.explain, "24.37 sq = 24.37");
});

test("a missing measurement is blank and flagged, never guessed; a measured zero means not needed", () => {
  const siding = q(spec("siding_squares"), roof({ sidingAreaSqft: null }));
  assert.deepEqual([siding.quantity, siding.status], [null, "needs_measurement"]);
  const none = q(spec("roof_squares"), null);
  assert.deepEqual([none.quantity, none.status], [null, "needs_measurement"]);
  const valleys = q(spec("valleys_ft"), roof({ valleysFt: 0 }));
  assert.deepEqual([valleys.quantity, valleys.status], [0, "not_needed"]);
});

test("a bad formula is refused with a reason", () => {
  assert.equal(autoSpecProblem(spec("roof_squares")), null);
  assert.match(autoSpecProblem({ ...spec("roof_squares"), measureKey: "window_count" })!, /measurement/);
  assert.match(autoSpecProblem(spec("roof_squares", { factor: 0 }))!, /factor/);
  assert.match(autoSpecProblem(spec("roof_squares", { wasteBps: 6000 }))!, /Waste/);
  assert.match(autoSpecProblem(spec("roof_squares", { wasteBps: 1.5 }))!, /Waste/);
  assert.match(autoSpecProblem({ ...spec("roof_squares"), factorOp: "x" })!, /times/);
  assert.match(autoSpecProblem({ ...spec("roof_squares"), rounding: "down" })!, /round/);
  assert.match(autoSpecProblem(null)!, /missing/);
});

// ---------- applying a template ----------
const P = (id: string, name: string, unit: string, retailCents: number, over: Partial<Product> = {}): Product => ({ id, sku: id.toUpperCase(), name, unit, retailCents, specialOrder: false, ...over });
const catalog = [
  P("vista", "Architectural shingles - Vista", "sq", 11_800), P("highlander", "Architectural shingles - Highlander", "sq", 13_500), P("designer", "Designer shingles", "sq", 17_900),
  P("starter", "Starter strip", "bundle", 4_800), P("ridge", "Ridge cap shingles", "bundle", 5_900), P("under", "Synthetic underlayment", "roll", 11_500),
  P("ice", "Ice and water shield", "roll", 9_800), P("drip", "Drip edge 10 ft", "ea", 1_150), P("nails", "Roofing nails 5 lb box", "ea", 2_600),
  P("panel", "Vinyl siding panel", "sq", 9_000), P("old", "Old shingle", "sq", 9_000, { active: false }),
];
const line = (over: Partial<TemplateLine>): TemplateLine => ({
  tier: null, sortOrder: 0, enabled: true, kind: "material", productId: null, description: null, unit: null, unitCostCents: null,
  qtyMode: "measure", auto: spec("roof_squares"), fixedQty: null, ...over,
});

test("apply: auto, fixed and enter-on-site lines; untiered goes into the tier being filled", () => {
  const t = { tiered: false, lines: [
    line({ productId: "vista", auto: spec("roof_squares", { wasteBps: 1000 }), sortOrder: 1 }),
    line({ productId: "nails", qtyMode: "fixed", auto: null, fixedQty: 2, sortOrder: 2 }),
    line({ kind: "labor", description: "Chimney flashing", unit: "ea", unitCostCents: 25_000, qtyMode: "site", auto: null, sortOrder: 3 }),
  ] };
  const { tiers, leftOut } = applyTemplate(t, roof(), catalog, { intoTier: "better" });
  assert.deepEqual(leftOut, []);
  assert.equal(tiers.length, 1);
  assert.equal(tiers[0].tier, "better");
  assert.equal(tiers[0].title, "Better - Architectural shingles - Vista");
  const [a, b, c] = tiers[0].items;
  assert.deepEqual([a.quantity, a.status, a.auto?.measureKey], [27, "ok", "roof_squares"]);
  assert.match(a.explain, /24\.37 sq \+ 10% waste = 27/);
  assert.deepEqual([b.quantity, b.status, b.auto], [2, "ok", null]);
  assert.deepEqual([c.quantity, c.status, c.description, c.unitCostCents, c.unit], [null, "enter_on_site", "Chimney flashing", 25_000, "ea"]);
  assert.equal("unitPriceCents" in a, false, "no price is set here");
});

test("apply: missing measurement leaves the line blank with a flag; no measurements at all does the same for every measured line", () => {
  const t = { tiered: false, lines: [line({ productId: "panel", auto: spec("siding_squares") }), line({ productId: "nails", qtyMode: "fixed", auto: null, fixedQty: 1 })] };
  const r = applyTemplate(t, roof({ sidingAreaSqft: null }), catalog);
  assert.deepEqual(r.tiers[0].items.map((i) => [i.quantity, i.status]), [[null, "needs_measurement"], [1, "ok"]]);
  const none = applyTemplate(t, null, catalog);
  assert.deepEqual(none.tiers[0].items.map((i) => [i.quantity, i.status]), [[null, "needs_measurement"], [1, "ok"]]);
  assert.deepEqual(readyItems(none.tiers[0].items).map((i) => i.productId), ["nails"]);
});

test("apply: tiered templates fill each tier that has its own lines; 'every tier' lines go into each", () => {
  const t = { tiered: true, lines: [
    line({ tier: "good", productId: "vista", sortOrder: 1 }), line({ tier: "best", productId: "designer", sortOrder: 1 }),
    line({ tier: null, productId: "drip", auto: spec("eaves_rakes_ft", { factor: 10, factorOp: "covers" }), sortOrder: 5 }),
  ] };
  const { tiers } = applyTemplate(t, roof(), catalog);
  assert.deepEqual(tiers.map((x) => x.tier), ["good", "best"]);
  assert.deepEqual(tiers.map((x) => x.items.map((i) => i.productId)), [["vista", "drip"], ["designer", "drip"]]);
});

test("apply: no product, an inactive product, no rate, or nothing to do on this roof is left out and reported", () => {
  const t = { tiered: false, lines: [
    line({ productId: null }), line({ productId: "old" }), line({ kind: "labor", description: "Valleys", unit: "lf", unitCostCents: null }),
    line({ productId: "ice", auto: spec("valleys_ft") }), line({ enabled: false, productId: "vista" }),
  ] };
  const { tiers, leftOut } = applyTemplate(t, roof({ valleysFt: 0 }), catalog);
  assert.equal(tiers.length, 0);
  assert.deepEqual(leftOut.map((l) => l.reason), ["no_product", "no_product", "no_rate", "not_needed"]);
});

// ---------- parity with the roofing assemblies it replaced ----------
const mat = (tier: Tier, role: string, productId: string | null, sortOrder: number, over: Partial<AssemblyLine> = {}): AssemblyLine => ({
  tier, role, kind: "material", productId, description: null, unit: null, coverage: null, unitCostCents: null, sortOrder, enabled: true, ...over,
});
const lab = (tier: Tier, role: string, cents: number | null, sortOrder: number, over: Partial<AssemblyLine> = {}): AssemblyLine => ({
  tier, role, kind: "labor", productId: null, description: null, unit: null, coverage: null, unitCostCents: cents, sortOrder, enabled: true, ...over,
});
const shingle = { good: "vista", better: "highlander", best: "designer" } as const;
const fullLines = (): AssemblyLine[] => (["good", "better", "best"] as const).flatMap((t) => [
  mat(t, "shingles", shingle[t], 1), mat(t, "starter", "starter", 2), mat(t, "ridge_cap", "ridge", 3, t === "best" ? { coverage: 25 } : {}),
  mat(t, "underlayment", "under", 4), mat(t, "ice_water", "ice", 5), mat(t, "drip_edge", "drip", 6), mat(t, "nails", "nails", 7, { coverage: 2 }),
  lab(t, "tear_off", 1800, 10, { description: "Tear off and haul away" }), lab(t, "install_shingles", 2600, 11), lab(t, "ridge_cap_labor", 150, 12),
  lab(t, "valley_labor", 120, 13, { unit: "LF" }), lab(t, "steep_labor", 500, 14, { enabled: t !== "good" }),
]);
const roofs: Measurements[] = [
  roof(), roof({ roofAreaSqft: 1000, ridgesHipsFt: 99, valleysFt: 0, rakesFt: 45, eavesFt: 60, pitches: [{ pitch: "4/12", areaSqft: 1000, percent: 100 }] }),
  roof({ roofAreaSqft: 3999, ridgesHipsFt: 210.7, valleysFt: 88.8, rakesFt: 130.1, eavesFt: 201.9, pitches: [{ pitch: "12/12", areaSqft: 3999, percent: 100 }] }),
  roof({ roofAreaSqft: 1503, ridgesHipsFt: 0.1, valleysFt: 12.3, rakesFt: 0, eavesFt: 0.4, pitches: [{ pitch: "8/12", areaSqft: 751, percent: 50 }, { pitch: "7/12", areaSqft: 752, percent: 50 }] }),
];

test("parity: the migrated Roofing template gives exactly what the roofing assemblies gave (quantities, lines, prices)", () => {
  const lines = fullLines();
  for (const m of roofs) {
    const before = buildRoofingTiers({ measurements: m, wastePct: 10, lines, products: catalog });
    const after = applyTemplate(templateFromAssembly(lines), m, catalog);
    assert.deepEqual(after.tiers.map((t) => t.tier), before.tiers.map((t) => t.tier));
    for (const [i, t] of after.tiers.entries()) {
      assert.deepEqual(readyItems(t.items), before.tiers[i].items, `${m.roofAreaSqft} sq ft, ${t.tier}`);
      const price = (items: typeof before.tiers[0]["items"]) => computeScope({ division: "roofing", tier: t.tier, title: "x", targetMarginBps: 4000, items }, catalog, ["roofing"]).saleCents;
      assert.equal(price(readyItems(t.items)), price(before.tiers[i].items));
    }
    assert.deepEqual(after.leftOut.map((l) => [l.tier, l.reason]), before.skipped.map((s) => [s.tier, s.reason]));
  }
});

test("parity: lines with no product or rate are still left out, as before", () => {
  const lines = [mat("good", "shingles", null, 1), mat("good", "starter", "starter", 2), lab("good", "tear_off", null, 3), lab("good", "install_shingles", 2600, 4)];
  const before = buildRoofingTiers({ measurements: roof(), wastePct: 10, lines, products: catalog });
  const after = applyTemplate(templateFromAssembly(lines), roof(), catalog);
  assert.deepEqual(readyItems(after.tiers[0].items), before.tiers[0].items);
  assert.deepEqual(after.leftOut.map((l) => l.reason), before.skipped.map((s) => s.reason));
});

// ---------- the template service ----------
const user = (id: string, role: Role): AuthUser => ({ id, email: `${id}@example.com`, fullName: id, role, active: true } as AuthUser);
const admin = user("admin1", "admin"), est = user("est1", "estimator"), est2 = user("est2", "estimator"), csr = user("csr1", "csr");
const pm = user("pm1", "production_manager");
const input = (over: Partial<TemplateInput> = {}): TemplateInput => ({
  name: "Gutters 5 inch", division: "gutters", tiered: false, notes: null, ballparkDefault: false,
  lines: [{ tier: null, sortOrder: 0, enabled: true, kind: "material", productId: "drip", description: null, unit: null, unitCostCents: null, qtyMode: "measure", auto: spec("gutter_ft", { factor: 10, factorOp: "covers" }), fixedQty: null }],
  ...over,
});
function deps() {
  const store = new MemoryTemplateStore();
  store.userNames.set("est1", "Estimator One");
  const audit: { action: string; entityId: string; summary: string }[] = [];
  return { store, audit, d: { store, productIds: async () => new Set(catalog.map((p) => p.id)) as ReadonlySet<string>, audit: async (e: { action: string; entityId: string; summary: string }) => { audit.push(e); }, packages: { usingTemplate: async () => [] } } };
}
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof TemplateError ? e.code : String(e); } };

test("CRUD: admins make company templates; estimators make personal ones; both are audited", async () => {
  const { d, store, audit } = deps();
  const company = await createTemplate(d, admin, input(), true);
  assert.equal(company.ownerId, null);
  const mine = await createTemplate(d, est, input({ name: "My gutters" }), false);
  assert.equal(mine.ownerId, "est1");
  assert.equal(await code(createTemplate(d, est, input(), true)), "forbidden");
  assert.equal(await code(createTemplate(d, csr, input(), false)), "forbidden");
  assert.equal(await code(createTemplate(d, pm, input(), false)), "forbidden");
  const changed = await updateTemplate(d, admin, company.id, input({ name: "Gutters 6 inch" }));
  assert.equal(changed.name, "Gutters 6 inch");
  await deleteTemplate(d, est, mine.id);
  assert.equal(store.templates.length, 1);
  assert.deepEqual(audit.map((a) => a.action), ["template.created", "template.created", "template.changed", "template.deleted"]);
});

test("permissions: company templates are seen by admins and estimators, changed only by admins", async () => {
  const { d } = deps();
  const t = await createTemplate(d, admin, input(), true);
  assert.equal(canSeeTemplate(est, t), true);
  assert.equal(canSeeTemplate(csr, t), false);
  assert.equal(canSeeTemplate(pm, t), false);
  assert.equal(canEditTemplate(est, t), false);
  assert.equal(await code(updateTemplate(d, est, t.id, input())), "forbidden");
  assert.equal(await code(deleteTemplate(d, est, t.id)), "forbidden");
  assert.equal(await code(listTemplates(d.store, csr)), "forbidden");
});

test("permissions: a personal template is only its owner's; an admin can see it to promote it but not change it", async () => {
  const { d } = deps();
  const mine = await createTemplate(d, est, input({ name: "Mine" }), false);
  assert.deepEqual((await listTemplates(d.store, est2)).map((t) => t.name), []);
  assert.equal(await code(getTemplate(d.store, est2, mine.id)), "not_found");
  assert.equal(await code(updateTemplate(d, est2, mine.id, input())), "not_found");
  assert.equal(await code(deleteTemplate(d, est2, mine.id)), "not_found");
  const seen = await listTemplates(d.store, admin);
  assert.deepEqual(seen.map((t) => [t.name, t.ownerName]), [["Mine", "Estimator One"]]);
  assert.equal(await code(updateTemplate(d, admin, mine.id, input())), "forbidden");
});

test("promote: admin only; the template becomes a company one that everyone can use, and who did it is kept", async () => {
  const { d, audit } = deps();
  const mine = await createTemplate(d, est, input({ name: "Mine" }), false);
  assert.equal(await code(promoteTemplate(d, est, mine.id)), "forbidden");
  const at = new Date("2026-12-01T15:00:00Z");
  const t = await promoteTemplate(d, admin, mine.id, at);
  assert.deepEqual([t.ownerId, t.promotedBy, t.promotedAt?.toISOString()], [null, "admin1", at.toISOString()]);
  assert.deepEqual((await listTemplates(d.store, est2)).map((x) => x.name), ["Mine"]);
  assert.equal(canEditTemplate(est, t), false, "the former owner no longer changes it");
  assert.match(audit.at(-1)!.summary, /Estimator One/);
});

test("list: company first, filtered by trade", async () => {
  const { d } = deps();
  await createTemplate(d, est, input({ name: "A mine" }), false);
  await createTemplate(d, admin, input({ name: "Z company" }), true);
  await createTemplate(d, admin, input({ name: "Roof", division: "roofing" }), true);
  assert.deepEqual((await listTemplates(d.store, est)).map((t) => t.name), ["Roof", "Z company", "A mine"]);
  assert.deepEqual((await listTemplates(d.store, est, { division: "roofing" })).map((t) => t.name), ["Roof"]);
});

test("validation: names, products, rates, units and formulas are checked, naming the line", () => {
  const ids = new Set(catalog.map((p) => p.id));
  const v = (over: Partial<TemplateInput>, company = true) => validateTemplate(input(over), ids, { company });
  const l = (over: Partial<TemplateLineInput>): TemplateLineInput => ({ ...input().lines[0], ...over });
  assert.throws(() => v({ name: "  " }), /name/);
  assert.throws(() => v({ division: "solar" as never }), /trade/);
  assert.throws(() => v({ lines: [l({ productId: "nope" })] }), /Line 1: pick a product/);
  assert.throws(() => v({ lines: [l({ kind: "labor", productId: null, description: "Hang", unit: "lf", unitCostCents: null })] }), /Line 1: enter a cost rate/);
  assert.throws(() => v({ lines: [l({ kind: "labor", productId: null, description: "Hang", unit: "l f", unitCostCents: 100 })] }), /unit/);
  assert.throws(() => v({ lines: [l({}), l({ auto: spec("roof_squares", { factor: -1 }) })] }), /Line 2: the factor/);
  assert.throws(() => v({ lines: [l({ qtyMode: "fixed", auto: null, fixedQty: 0 })] }), /quantity above 0/);
  assert.throws(() => v({ ballparkDefault: true }), /ballpark/);                         // gutters
  assert.throws(() => v({ division: "roofing", ballparkDefault: true }, false), /ballpark/); // personal
  const ok = v({ name: "  Roof   tear-off ", division: "roofing", ballparkDefault: true, lines: [l({ tier: "good" }), l({ qtyMode: "site", auto: null })] });
  assert.equal(ok.name, "Roof tear-off");
  assert.deepEqual(ok.lines.map((x) => [x.tier, x.sortOrder, x.auto === null]), [[null, 10, false], [null, 20, true]]);   // untiered: tier dropped
  const labor = v({ lines: [l({ kind: "labor", productId: "drip", description: " Hang  gutters ", unit: "", unitCostCents: 450 })] }).lines[0];
  assert.deepEqual([labor.productId, labor.description, labor.unit], [null, "Hang gutters", "ea"]);
});

test("ballpark: only one company roofing template carries the flag", async () => {
  const { d, store } = deps();
  const a = await createTemplate(d, admin, input({ name: "A", division: "roofing", ballparkDefault: true }), true);
  const b = await createTemplate(d, admin, input({ name: "B", division: "roofing", ballparkDefault: true }), true);
  assert.equal((await store.ballparkTemplate())!.id, b.id);
  assert.equal((await store.get(a.id))!.ballparkDefault, false);
});

test("save this scope as my template: tiers kept, auto lines keep their formula, others become fixed quantities", async () => {
  const { d } = deps();
  const scopes = new MemoryScopeStore();
  scopes.jobs.push({ id: "j1", stage: "inspected", divisions: ["roofing"], estimatorId: "est1", productionManagerId: null });
  scopes.products = catalog;
  const auto = spec("roof_squares", { wasteBps: 1000 });
  for (const tier of ["good", "best"] as const) {
    await scopes.saveScope("j1", computeScope({ division: "roofing", tier, title: tier, targetMarginBps: 4000, items: [
      { kind: "material", productId: tier === "good" ? "vista" : "designer", quantity: 27, auto, manual: tier === "best" },
      { kind: "labor", description: "Haul away", unit: "ea", unitCostCents: 30_000, quantity: 1 },
    ] }, catalog, ["roofing"]));
  }
  const t = await saveScopeAsTemplate({ ...d, scopes }, est, { jobId: "j1", division: "roofing", name: "My roof" });
  assert.deepEqual([t.ownerId, t.tiered, t.source, t.division], ["est1", true, "scope", "roofing"]);
  assert.deepEqual(t.lines.map((l) => [l.tier, l.kind, l.qtyMode, l.fixedQty]), [
    ["good", "material", "measure", null], ["good", "labor", "fixed", 1], ["best", "material", "measure", null], ["best", "labor", "fixed", 1],
  ]);
  assert.deepEqual(t.lines[2].auto, auto);
  assert.equal(await code(saveScopeAsTemplate({ ...d, scopes }, est2, { jobId: "j1", division: "roofing", name: "x" })), "forbidden");
  assert.equal(await code(saveScopeAsTemplate({ ...d, scopes }, est, { jobId: "j1", division: "siding", name: "x" })), "wrong_trade");
  scopes.jobs[0].divisions.push("gutters");
  assert.equal(await code(saveScopeAsTemplate({ ...d, scopes }, est, { jobId: "j1", division: "gutters", name: "x" })), "no_scope");
});
