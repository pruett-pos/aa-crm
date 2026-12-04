import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AuthUser } from "../src/lib/auth/store.ts";
import type { Role } from "../src/lib/auth/roles.ts";
import type { Measurements } from "../src/lib/measurements/types.ts";
import { MemoryMeasurementStore } from "../src/lib/measurements/memory-store.ts";
import { MemoryScopeStore } from "../src/lib/scopes/memory-store.ts";
import { ScopeInputError, computeScope } from "../src/lib/scopes/service.ts";
import type { Product, ScopeItemInput, Tier } from "../src/lib/scopes/types.ts";
import { MemoryTemplateStore } from "../src/lib/estimating/template-memory-store.ts";
import { TemplateError } from "../src/lib/estimating/template-service.ts";
import { fillFromTemplate, recomputeAutoItems, refreshQuantities, type ScopeAutoDeps } from "../src/lib/estimating/scope-auto.ts";
import { planRefresh, readyItems, type AutoSpec, type TemplateLine } from "../src/lib/estimating/templates.ts";

const user = (id: string, role: Role): AuthUser => ({ id, email: `${id}@example.com`, fullName: id, role, active: true } as AuthUser);
const est = user("est1", "estimator"), other = user("est2", "estimator"), admin = user("admin1", "admin"), pm = user("pm1", "production_manager");

const roof = (over: Partial<Measurements> = {}): Measurements => ({
  roofAreaSqft: 2810, facets: 10, pitches: [{ pitch: "6/12", areaSqft: 2810, percent: 100 }],
  ridgesHipsFt: 99, valleysFt: 20, rakesFt: 80, eavesFt: 120, flashingFt: 0, stepFlashingFt: 0, sidingAreaSqft: null, ...over,
});
const P = (id: string, name: string, unit: string, retailCents: number): Product => ({ id, sku: id, name, unit, retailCents, specialOrder: false });
const catalog = [P("shg", "Shingles", "bundle", 4_000), P("ridge", "Ridge cap", "bundle", 6_000), P("panel", "Siding panel", "sq", 9_000), P("gut", "Gutter 10 ft", "ea", 2_500)];
const spec = (measureKey: AutoSpec["measureKey"], over: Partial<AutoSpec> = {}): AutoSpec => ({ measureKey, factor: 1, factorOp: "per", wasteBps: 0, rounding: "up", ...over });
const line = (over: Partial<TemplateLine>): TemplateLine => ({
  tier: null, sortOrder: 0, enabled: true, kind: "material", productId: null, description: null, unit: null, unitCostCents: null,
  qtyMode: "measure", auto: spec("roof_squares"), fixedQty: null, ...over,
});

function setup() {
  const scopes = new MemoryScopeStore();
  scopes.jobs.push({ id: "j1", stage: "inspected", divisions: ["roofing", "siding"], estimatorId: "est1", productionManagerId: null });
  scopes.products = catalog;
  const measurements = new MemoryMeasurementStore();
  measurements.addJob({ divisions: ["roofing", "siding"] });
  const templates = new MemoryTemplateStore();
  const cleared: string[] = [];
  const contracts = { signed: false, async hasSignedContract() { return this.signed; }, async clearSelectionIfSelected(_j: string, d: string, t: Tier) { cleared.push(`${d}:${t}`); } };
  const deps: ScopeAutoDeps = { scopes, measurements, templates, contracts };
  const measure = (m: Measurements, source: "hover" | "manual" = "hover") =>
    measurements.insert("j1", { ...m, source, hoverJobId: null, hoverModelId: null, raw: null, note: null, createdBy: "est1" });
  const tmpl = async (name: string, lines: TemplateLine[], over: { division?: "roofing" | "siding"; tiered?: boolean; ownerId?: string | null } = {}) =>
    templates.create({ name, division: over.division ?? "roofing", tiered: over.tiered ?? false, notes: null, ballparkDefault: false, ownerId: over.ownerId ?? null, createdBy: "admin1", source: null, lines });
  return { scopes, measurements, templates, contracts, cleared, deps, measure, tmpl };
}
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof TemplateError ? e.code : String(e); } };

const roofTemplate = [
  line({ productId: "shg", auto: spec("roof_squares", { factor: 3, wasteBps: 1000 }), sortOrder: 1 }),
  line({ productId: "ridge", auto: spec("ridge_hip_ft", { factor: 33, factorOp: "covers" }), sortOrder: 2 }),
  line({ kind: "labor", description: "Install", unit: "sq", unitCostCents: 9_000, auto: spec("roof_squares", { rounding: "two_decimals" }), sortOrder: 3 }),
  line({ kind: "misc", description: "Dumpster", unit: "ea", unitCostCents: 45_000, qtyMode: "fixed", auto: null, fixedQty: 1, sortOrder: 4 }),
  line({ kind: "labor", description: "Chimney flashing", unit: "ea", unitCostCents: 20_000, qtyMode: "site", auto: null, sortOrder: 5 }),
];

test("start from template: quantities from the newest Hover or typed-in measurements, each with how it was worked out", async () => {
  const s = setup();
  await s.measure(roof({ roofAreaSqft: 1000 }), "hover");
  const newest = await s.measure(roof(), "manual");
  const t = await s.tmpl("Roof", roofTemplate);
  const r = await fillFromTemplate(s.deps, est, { jobId: "j1", templateId: t.id, division: "roofing", tier: "better" });
  assert.deepEqual(r.measurements && [r.measurements.id, r.measurements.source], [newest.id, "manual"]);
  assert.deepEqual(r.tiers.map((x) => x.tier), ["better"]);
  const items = r.tiers[0].items;
  assert.deepEqual(items.map((i) => [i.quantity, i.status]), [[93, "ok"], [3, "ok"], [28.1, "ok"], [1, "ok"], [null, "enter_on_site"]]);
  assert.equal(items[0].explain, "28.1 sq × 3 bundle/sq + 10% waste = 93");
  assert.equal(items[1].explain, "99 ft ÷ 33 ft per bundle = 3");
  assert.deepEqual(r.products.map((p) => p.id).sort(), ["ridge", "shg"]);
  assert.equal(JSON.stringify(r).includes("unitPriceCents"), false, "no price is set when filling");
  // Nothing was saved.
  assert.equal((await s.scopes.listScopes("j1")).length, 0);
});

test("missing measurement: a job with no Hover or typed-in measurements gets blank, flagged lines; nothing is guessed", async () => {
  const s = setup();
  const t = await s.tmpl("Roof", roofTemplate);
  const r = await fillFromTemplate(s.deps, est, { jobId: "j1", templateId: t.id, division: "roofing", tier: "good" });
  assert.equal(r.measurements, null);
  assert.deepEqual(r.tiers[0].items.map((i) => [i.quantity, i.status]), [[null, "needs_measurement"], [null, "needs_measurement"], [null, "needs_measurement"], [1, "ok"], [null, "enter_on_site"]]);
  // Siding area Hover didn't send: blank and flagged, even with a roof measured.
  await s.measure(roof({ sidingAreaSqft: null }));
  const sid = await s.tmpl("Siding", [line({ productId: "panel", auto: spec("siding_squares", { wasteBps: 1000 }) })], { division: "siding" });
  const r2 = await fillFromTemplate(s.deps, est, { jobId: "j1", templateId: sid.id, division: "siding", tier: "good" });
  assert.deepEqual(r2.tiers[0].items.map((i) => [i.quantity, i.status]), [[null, "needs_measurement"]]);
});

test("the aerial estimate is never used: quantities come only from the job's measurement store", async () => {
  // A job whose only numbers are an aerial estimate has no measurement records, so measured lines stay blank (above).
  // And the code that fills and refreshes scopes cannot reach the aerial estimate at all.
  for (const f of [
    "../src/lib/estimating/scope-auto.ts", "../src/lib/estimating/templates.ts", "../src/lib/estimating/template-service.ts",
    "../src/app/api/jobs/[jobId]/scopes/from-template/route.ts", "../src/app/api/jobs/[jobId]/scopes/refresh-quantities/route.ts",
    "../src/app/api/jobs/[jobId]/scopes/[division]/[tier]/route.ts", "../src/app/jobs/[jobId]/scope/scope-builder.tsx",
  ]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(src, /aerial|google-solar/i, f);
  }
  const deps = readFileSync(new URL("../src/lib/estimating/index.ts", import.meta.url), "utf8");
  assert.match(deps, /measurements: getMeasurementStore\(\)/);
  const page = readFileSync(new URL("../src/app/jobs/[jobId]/scope/page.tsx", import.meta.url), "utf8");
  assert.match(page, /const latest = \(await getMeasurementStore\(\)\.list\(jobId\)\)\[0\]/);
  assert.match(page, /latest=\{latest \?/);
});

test("tiered templates fill each package; several templates can be added to one scope", async () => {
  const s = setup();
  await s.measure(roof());
  const tiered = await s.tmpl("G/B/B", [line({ tier: "good", productId: "shg" }), line({ tier: "best", productId: "shg", auto: spec("roof_squares", { factor: 3 }) })], { tiered: true });
  const r = await fillFromTemplate(s.deps, est, { jobId: "j1", templateId: tiered.id, division: "roofing", tier: "good" });
  assert.deepEqual(r.tiers.map((x) => [x.tier, x.items[0].quantity]), [["good", 29], ["best", 85]]);
  const extras = await s.tmpl("Extras", [line({ productId: "ridge", auto: spec("ridge_hip_ft", { factor: 33, factorOp: "covers" }) })]);
  const r2 = await fillFromTemplate(s.deps, est, { jobId: "j1", templateId: extras.id, division: "roofing", tier: "good" });
  // The builder appends: the saved scope holds both templates' lines.
  const items = [...readyItems(r.tiers[0].items), ...readyItems(r2.tiers[0].items)].map((i, n) => ({ ...i, auto: [r.tiers[0].items, r2.tiers[0].items].flat()[n].auto }));
  const saved = computeScope({ division: "roofing", tier: "good", title: "Good", targetMarginBps: 4000, items: recomputeAutoItems(items, roof()) }, catalog, ["roofing", "siding"]);
  assert.deepEqual(saved.items.map((i) => [i.productId, i.quantity, i.auto?.measureKey]), [["shg", 29, "roof_squares"], ["ridge", 3, "ridge_hip_ft"]]);
});

test("filling checks who, which job, which trade, and a signed contract", async () => {
  const s = setup();
  const t = await s.tmpl("Roof", roofTemplate);
  const mine = await s.tmpl("Theirs", roofTemplate, { ownerId: "est2" });
  const fill = (u: AuthUser, over: Partial<{ jobId: string; templateId: string; division: string }> = {}) =>
    code(fillFromTemplate(s.deps, u, { jobId: "j1", templateId: t.id, division: "roofing", tier: "good", ...over }));
  assert.equal(await fill(est), "ok");
  assert.equal(await fill(admin), "ok");
  assert.equal(await fill(other), "forbidden");                    // not their job
  assert.equal(await fill(pm), "forbidden");
  assert.equal(await fill(est, { jobId: "nope" }), "not_found");
  assert.equal(await fill(est, { division: "gutters" }), "wrong_trade");
  assert.equal(await fill(est, { division: "siding" }), "wrong_trade");   // a roofing template on the siding tab
  assert.equal(await fill(est, { templateId: mine.id }), "not_found");    // someone else's personal template
  s.contracts.signed = true;
  assert.equal(await fill(est), "contract_signed");
});

test("saving: the server works automatic quantities out again (a changed number is not trusted); manual ones are kept", () => {
  const m = roof();
  const auto = spec("roof_squares", { factor: 3, wasteBps: 1000 });
  const items: ScopeItemInput[] = [
    { kind: "material", productId: "shg", quantity: 5, auto },                  // tampered: 93 is right
    { kind: "material", productId: "shg", quantity: 100, auto, manual: true },  // typed over: kept
    { kind: "material", productId: "ridge", quantity: 7 },                      // typed by hand: kept
  ];
  assert.deepEqual(recomputeAutoItems(items, m).map((i) => i.quantity), [93, 100, 7]);
  assert.throws(() => recomputeAutoItems([{ kind: "material", productId: "panel", quantity: 3, auto: spec("siding_squares") }], m), (e) => e instanceof ScopeInputError && /needs a measurement/.test(e.message));
  assert.throws(() => recomputeAutoItems([{ kind: "material", productId: "shg", quantity: 3, auto }], null), /needs a measurement/);
  assert.throws(() => recomputeAutoItems([{ kind: "material", productId: "shg", quantity: 3, auto: spec("valleys_ft") }], roof({ valleysFt: 0 })), /isn't needed/);
});

test("reset to auto: a line set back to automatic takes the worked-out quantity again", () => {
  const auto = spec("roof_squares", { factor: 3, wasteBps: 1000 });
  const typed: ScopeItemInput = { kind: "material", productId: "shg", quantity: 100, auto, manual: true };
  assert.equal(recomputeAutoItems([typed], roof())[0].quantity, 100);
  assert.equal(recomputeAutoItems([{ ...typed, manual: false }], roof())[0].quantity, 93);
  // The builder's "Reset to auto" sets the worked-out quantity and clears Manual.
  const builder = readFileSync(new URL("../src/app/jobs/[jobId]/scope/scope-builder.tsx", import.meta.url), "utf8");
  assert.match(builder, /onReset=\{\(q\) => setLine\(i, \{ quantity: String\(q\), manual: false \}\)\}/);
  assert.match(builder, /onChange=\{\(v\) => setLine\(i, \{ quantity: v, manual: l\.auto \? true : l\.manual \}\)\}/);
});

async function savedJob(s: ReturnType<typeof setup>) {
  const auto = spec("roof_squares", { factor: 3, wasteBps: 1000 });
  const items: ScopeItemInput[] = [
    { kind: "material", productId: "shg", quantity: 93, auto },
    { kind: "material", productId: "ridge", quantity: 10, auto: spec("ridge_hip_ft", { factor: 33, factorOp: "covers" }), manual: true },
    { kind: "material", productId: "gut", quantity: 2, auto: spec("valleys_ft", { factor: 10, factorOp: "covers" }) },
    { kind: "labor", description: "Install", unit: "sq", unitCostCents: 9_000, quantity: 28.1, auto: spec("roof_squares", { rounding: "two_decimals" }) },
    { kind: "misc", description: "Dumpster", unit: "ea", unitCostCents: 45_000, quantity: 1 },
  ];
  await s.scopes.saveScope("j1", computeScope({ division: "roofing", tier: "good", title: "Good", targetMarginBps: 4000, items }, catalog, ["roofing", "siding"]));
  await s.scopes.saveScope("j1", computeScope({ division: "roofing", tier: "best", title: "Best", targetMarginBps: 4000, items: items.slice(4) }, catalog, ["roofing", "siding"]));
}

test("refresh: automatic quantities follow new measurements, manual ones are kept, and the estimator sees what changed", async () => {
  const s = setup();
  await s.measure(roof());
  await savedJob(s);
  await s.measure(roof({ roofAreaSqft: 3000, ridgesHipsFt: 150, valleysFt: 0 }));
  const before = (await s.scopes.listScopes("j1")).find((x) => x.tier === "good")!;
  const r = await refreshQuantities(s.deps, est, "j1");
  assert.equal(r.scopesChanged, 1);
  assert.deepEqual(r.changes.map((c) => [c.tier, c.label, c.from, c.to, c.kind]), [
    ["good", "Shingles", 93, 99, "changed"],         // 30 sq x 3 + 10% = 99
    ["good", "Gutter 10 ft", 2, null, "removed"],    // no valleys now
    ["good", "Install", 28.1, 30, "changed"],
  ]);
  const after = (await s.scopes.listScopes("j1")).find((x) => x.tier === "good")!;
  assert.deepEqual(after.items.map((i) => [i.description, i.quantity, i.manual]), [["Shingles", 99, false], ["Ridge cap", 10, true], ["Install", 30, false], ["Dumpster", 1, false]]);
  assert.ok(after.saleCents > before.saleCents, "priced again through computeScope");
  assert.deepEqual(s.cleared, ["roofing:good"], "only the package that changed loses a customer's pick");
  // A second refresh has nothing to do.
  assert.deepEqual((await refreshQuantities(s.deps, est, "j1")).changes, []);
});

test("refresh: a measurement that is now missing keeps the line as it was and says so", async () => {
  const s = setup();
  await s.measure(roof({ sidingAreaSqft: 2000 }));
  await s.scopes.saveScope("j1", computeScope({ division: "siding", tier: "good", title: "Good", targetMarginBps: 4000, items: [
    { kind: "material", productId: "panel", quantity: 20, auto: spec("siding_squares", { rounding: "two_decimals" }) },
  ] }, catalog, ["roofing", "siding"]));
  await s.measure(roof({ sidingAreaSqft: null }));
  const r = await refreshQuantities(s.deps, est, "j1");
  assert.deepEqual(r.changes.map((c) => [c.label, c.kind]), [["Siding panel", "missing"]]);
  assert.equal(r.scopesChanged, 0);
  assert.equal((await s.scopes.listScopes("j1"))[0].items[0].quantity, 20);
});

test("refresh: only admin or the job's estimator, never after the contract is signed", async () => {
  const s = setup();
  await s.measure(roof());
  await savedJob(s);
  assert.equal(await code(refreshQuantities(s.deps, other, "j1")), "forbidden");
  assert.equal(await code(refreshQuantities(s.deps, pm, "j1")), "forbidden");
  assert.equal(await code(refreshQuantities(s.deps, admin, "j1")), "ok");
  s.contracts.signed = true;
  assert.equal(await code(refreshQuantities(s.deps, est, "j1")), "contract_signed");
});

test("planRefresh (also used by the builder's banner) leaves hand-typed and manual lines alone", () => {
  const items = [
    { description: "A", quantity: 5, auto: spec("roof_squares", { rounding: "two_decimals" }) },
    { description: "B", quantity: 5, auto: spec("roof_squares"), manual: true },
    { description: "C", quantity: 5 },
  ];
  const r = planRefresh(items, roof());
  assert.deepEqual(r.quantities, [28.1, 5, 5]);
  assert.deepEqual(r.changes.map((c) => c.label), ["A"]);
});

test("the new routes check the role", () => {
  for (const f of ["from-template", "refresh-quantities", "[division]/save-template"]) {
    const src = readFileSync(new URL(`../src/app/api/jobs/[jobId]/scopes/${f}/route.ts`, import.meta.url), "utf8");
    assert.match(src, /requireRole\("admin", "estimator"\)/, f);
  }
  const promote = readFileSync(new URL("../src/app/api/templates/[id]/promote/route.ts", import.meta.url), "utf8");
  assert.match(promote, /requireRole\("admin"\)/);
});
