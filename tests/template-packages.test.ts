import { test } from "node:test";
import assert from "node:assert/strict";
import type { AuthUser } from "../src/lib/auth/store.ts";
import type { Role } from "../src/lib/auth/roles.ts";
import type { Measurements } from "../src/lib/measurements/types.ts";
import { MemoryMeasurementStore } from "../src/lib/measurements/memory-store.ts";
import { MemoryScopeStore } from "../src/lib/scopes/memory-store.ts";
import { computeScope } from "../src/lib/scopes/service.ts";
import type { Product, Tier } from "../src/lib/scopes/types.ts";
import type { Division } from "../src/lib/rules.ts";
import { MemoryTemplateStore } from "../src/lib/estimating/template-memory-store.ts";
import { MemoryPackageStore } from "../src/lib/estimating/package-memory-store.ts";
import { TemplateError, deleteTemplate, updateTemplate, type TemplateInput } from "../src/lib/estimating/template-service.ts";
import {
  createPackage, deletePackage, getPackage, listPackages, packageDivisions, promotePackage, updatePackage, type PackageInput,
} from "../src/lib/estimating/package-service.ts";
import { fillFromPackage, fillFromTemplate, packageSummary, type PackageFillDeps } from "../src/lib/estimating/scope-auto.ts";
import type { AutoSpec, TemplateLine } from "../src/lib/estimating/templates.ts";

const user = (id: string, role: Role): AuthUser => ({ id, email: `${id}@example.com`, fullName: id, role, active: true } as AuthUser);
const admin = user("admin1", "admin"), est = user("est1", "estimator"), est2 = user("est2", "estimator");
const others = (["csr", "production_manager", "crew_leader", "accounting"] as Role[]).map((r) => user(`u-${r}`, r));

const P = (id: string, name: string, unit: string, retailCents: number): Product => ({ id, sku: id, name, unit, retailCents, specialOrder: false });
const catalog = [P("shg", "Shingles", "bundle", 4_000), P("gut", "Gutter 10 ft", "ea", 2_500), P("panel", "Siding panel", "sq", 9_000)];
const spec = (measureKey: AutoSpec["measureKey"], over: Partial<AutoSpec> = {}): AutoSpec => ({ measureKey, factor: 1, factorOp: "per", wasteBps: 0, rounding: "up", ...over });
const line = (over: Partial<TemplateLine>): TemplateLine => ({
  tier: null, sortOrder: 0, enabled: true, kind: "material", productId: null, description: null, unit: null, unitCostCents: null,
  qtyMode: "measure", auto: spec("roof_squares"), fixedQty: null, ...over,
});
const roof = (): Measurements => ({
  roofAreaSqft: 2000, facets: 8, pitches: [{ pitch: "6/12", areaSqft: 2000, percent: 100 }],
  ridgesHipsFt: 60, valleysFt: 0, rakesFt: 80, eavesFt: 100, flashingFt: 0, stepFlashingFt: 0, sidingAreaSqft: null,
});

function setup(jobDivisions: Division[] = ["roofing", "gutters"]) {
  const templates = new MemoryTemplateStore();
  templates.userNames.set("est1", "Estimator One");
  const packages = new MemoryPackageStore(templates);
  packages.userNames.set("est1", "Estimator One");
  const audit: { action: string; summary: string }[] = [];
  const d = { packages, templates, audit: async (e: { action: string; summary: string }) => { audit.push(e); } };
  const tdeps = { store: templates, productIds: async () => new Set(catalog.map((p) => p.id)) as ReadonlySet<string>, audit: d.audit, packages };

  const scopes = new MemoryScopeStore();
  scopes.jobs.push({ id: "j1", stage: "inspected", divisions: [...jobDivisions], estimatorId: "est1", productionManagerId: null });
  scopes.products = catalog;
  const measurements = new MemoryMeasurementStore();
  measurements.addJob({ divisions: jobDivisions });
  const contracts = { signed: false, async hasSignedContract() { return this.signed; }, async clearSelectionIfSelected() {} };
  const added: string[] = [];
  const fill: PackageFillDeps = {
    scopes, measurements, templates, contracts, packages,
    addTrade: async (jobId, division) => { added.push(division); scopes.jobs.find((j) => j.id === jobId)!.divisions.push(division); },
  };
  const tmpl = (name: string, division: Division, lines: TemplateLine[], over: { tiered?: boolean; ownerId?: string | null } = {}) =>
    templates.create({ name, division, tiered: over.tiered ?? false, notes: null, ballparkDefault: false, ownerId: over.ownerId ?? null, createdBy: "admin1", source: null, lines });
  const measure = () => measurements.insert("j1", { ...roof(), source: "hover", hoverJobId: null, hoverModelId: null, raw: null, note: null, createdBy: "est1" });
  return { templates, packages, audit, d, tdeps, scopes, contracts, added, fill, tmpl, measure };
}
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof TemplateError ? e.code : String(e); } };
const message = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as Error).message; } };
const pkg = (name: string, templateIds: string[], divisionOf?: Record<string, string>): PackageInput & { divisionOf?: Record<string, string> } => ({ name, notes: null, templateIds, divisionOf });

const roofLines = [line({ productId: "shg", auto: spec("roof_squares", { factor: 3 }) })];
const gutterLines = [line({ productId: "gut", auto: spec("gutter_ft", { factor: 10, factorOp: "covers" }) })];

// ---------- Validation ----------
test("a package keeps one template per trade, in trade order, and names the trades it covers", async () => {
  const s = setup();
  const g = await s.tmpl("Gutters 5 inch", "gutters", gutterLines);
  const r = await s.tmpl("Roof - architectural", "roofing", roofLines);
  const p = await createPackage(s.d, admin, { name: "  Storm   roof + gutters ", notes: " Hail jobs ", templateIds: [g.id, r.id] }, true);
  assert.equal(p.name, "Storm roof + gutters");
  assert.equal(p.notes, "Hail jobs");
  assert.equal(p.ownerId, null);
  assert.deepEqual(packageDivisions(p), ["roofing", "gutters"]);
  assert.deepEqual(p.items.map((i) => i.templateName), ["Roof - architectural", "Gutters 5 inch"]);
  assert.match(s.audit[0].summary, /company package "Storm roof \+ gutters" \(roofing, gutters\)/);
});

test("two templates for one trade are refused", async () => {
  const s = setup();
  const a = await s.tmpl("Roof A", "roofing", roofLines), b = await s.tmpl("Roof B", "roofing", roofLines);
  assert.equal(await code(createPackage(s.d, admin, pkg("Two roofs", [a.id, b.id]), true)), "invalid_template");
  assert.match(await message(createPackage(s.d, admin, pkg("Two roofs", [a.id, b.id]), true)), /only one template per trade.*roofing/i);
  // The database keeps the rule too (unique per package and trade).
  await assert.rejects(s.packages.create({ name: "x", notes: null, ownerId: null, createdBy: "admin1", items: [{ templateId: a.id, division: "roofing" }, { templateId: b.id, division: "roofing" }] }));
});

test("a template picked for the wrong trade is refused", async () => {
  const s = setup();
  const r = await s.tmpl("Roof A", "roofing", roofLines);
  const m = await message(createPackage(s.d, admin, pkg("Mixed up", [r.id], { [r.id]: "gutters" }), true));
  assert.equal(m, `"Roof A" is a roofing template, not gutters`);
  assert.equal(await code(createPackage(s.d, admin, pkg("Right", [r.id], { [r.id]: "roofing" }), true)), "ok");
});

test("name, notes and at least one template are checked; unknown or unseen templates are refused", async () => {
  const s = setup();
  const r = await s.tmpl("Roof A", "roofing", roofLines);
  const theirs = await s.tmpl("Their roof", "roofing", roofLines, { ownerId: "est2" });
  assert.match(await message(createPackage(s.d, admin, pkg(" ", [r.id]), true)), /1 to 120/);
  assert.match(await message(createPackage(s.d, admin, pkg("x".repeat(121), [r.id]), true)), /1 to 120/);
  assert.match(await message(createPackage(s.d, admin, { name: "n", notes: "x".repeat(2001), templateIds: [r.id] }, true)), /notes are too long/);
  assert.match(await message(createPackage(s.d, admin, pkg("Empty", []), true)), /at least one trade/);
  assert.match(await message(createPackage(s.d, admin, pkg("Gone", ["nope"]), true)), /no longer exists/);
  // est1 can't see est2's personal template.
  assert.match(await message(createPackage(s.d, est, pkg("Borrowed", [theirs.id]), false)), /no longer exists/);
});

test("a company package uses company templates only; a personal one may use the owner's own templates", async () => {
  const s = setup();
  const mine = await s.tmpl("My roof", "roofing", roofLines, { ownerId: "est1" });
  const adminsOwn = await s.tmpl("Admin's roof", "roofing", roofLines, { ownerId: "admin1" });
  assert.match(await message(createPackage(s.d, admin, pkg("Co", [adminsOwn.id]), true)), /company package can only use company templates/);
  assert.equal(await code(createPackage(s.d, est, pkg("Mine", [mine.id]), false)), "ok");
});

// ---------- Roles ----------
test("roles: only admins make or change company packages; estimators keep their own; everyone else is refused", async () => {
  const s = setup();
  const r = await s.tmpl("Roof A", "roofing", roofLines);
  const g = await s.tmpl("Gutters", "gutters", gutterLines);
  for (const u of others) {
    assert.equal(await code(createPackage(s.d, u, pkg("x", [r.id]), false)), "forbidden", u.role);
    assert.equal(await code(listPackages(s.packages, u)), "forbidden", u.role);
  }
  assert.equal(await code(createPackage(s.d, est, pkg("Co", [r.id]), true)), "forbidden");
  const co = await createPackage(s.d, admin, pkg("Co", [r.id]), true);
  assert.equal(await code(updatePackage(s.d, est, co.id, pkg("Co 2", [r.id, g.id]))), "forbidden");
  assert.equal(await code(deletePackage(s.d, est, co.id)), "forbidden");
  for (const u of others) assert.equal(await code(getPackage(s.packages, u, co.id)), "forbidden", u.role);

  const mine = await createPackage(s.d, est, pkg("Mine", [r.id]), false);
  assert.equal(mine.ownerId, "est1");
  const changed = await updatePackage(s.d, est, mine.id, pkg("Mine, with gutters", [r.id, g.id]));
  assert.deepEqual(packageDivisions(changed), ["roofing", "gutters"]);
  // Someone else's personal package: another estimator can't see it; an admin sees it but can't change it.
  assert.equal(await code(getPackage(s.packages, est2, mine.id)), "not_found");
  assert.equal(await code(updatePackage(s.d, admin, mine.id, pkg("Taken", [r.id]))), "forbidden");
  assert.deepEqual((await listPackages(s.packages, est)).map((p) => p.name), ["Co", "Mine, with gutters"]);
  assert.deepEqual((await listPackages(s.packages, est2)).map((p) => p.name), ["Co"]);
  assert.deepEqual((await listPackages(s.packages, admin)).map((p) => p.name), ["Co", "Mine, with gutters"]);
});

test("an admin promotes a personal package to company once its templates are company templates", async () => {
  const s = setup();
  const r = await s.tmpl("Roof A", "roofing", roofLines);
  const myGutters = await s.tmpl("My gutters", "gutters", gutterLines, { ownerId: "est1" });
  const mine = await createPackage(s.d, est, pkg("Storm", [r.id, myGutters.id]), false);
  assert.equal(await code(promotePackage(s.d, est, mine.id)), "forbidden");
  assert.equal(await message(promotePackage(s.d, admin, mine.id)), `Make these templates company templates first: "My gutters"`);
  await s.templates.promote(myGutters.id, "admin1", new Date());
  const p = await promotePackage(s.d, admin, mine.id);
  assert.equal(p.ownerId, null);
  assert.match(s.audit.at(-1)!.summary, /company package \(it was Estimator One's\)/);
  assert.equal(await code(updatePackage(s.d, est, p.id, pkg("Storm 2", [r.id]))), "forbidden");
});

// ---------- Deleting a template a package uses ----------
test("deleting a template a package uses is refused, naming the packages; after taking it out, it deletes", async () => {
  const s = setup();
  const r = await s.tmpl("Roof A", "roofing", roofLines);
  const g = await s.tmpl("Gutters", "gutters", gutterLines);
  const a = await createPackage(s.d, admin, pkg("Storm roof + gutters", [r.id, g.id]), true);
  await createPackage(s.d, admin, pkg("Full exterior", [r.id]), true);
  await createPackage(s.d, est2, pkg("Est2's own", [r.id]), false);

  assert.equal(await code(deleteTemplate(s.tdeps, admin, r.id)), "in_use");
  assert.equal(await message(deleteTemplate(s.tdeps, admin, r.id)), `This template is used by the packages "Est2's own", "Full exterior" and "Storm roof + gutters". Take it out of them first.`);

  assert.equal(await message(deleteTemplate(s.tdeps, admin, g.id)), `This template is used by the package "Storm roof + gutters". Take it out of it first.`);
  await updatePackage(s.d, admin, a.id, pkg("Storm roof + gutters", [r.id]));
  await deleteTemplate(s.tdeps, admin, g.id);
  assert.equal(await s.templates.get(g.id), null);
});

test("a personal template used by others' packages: the message names only what this person can see", async () => {
  const s = setup();
  const mine = await s.tmpl("My roof", "roofing", roofLines, { ownerId: "est1" });
  await createPackage(s.d, est, pkg("My storm", [mine.id]), false);
  // An admin's package can't use est1's personal template as a company package, but could personally (admins see it).
  await createPackage(s.d, admin, pkg("Admin's test", [mine.id]), false);
  assert.equal(await message(deleteTemplate(s.tdeps, est, mine.id)), `This template is used by the packages "My storm" and 1 other. Take it out of them first.`);
});

test("a template's trade can't change while a package uses it", async () => {
  const s = setup();
  const r = await s.tmpl("Roof A", "roofing", roofLines);
  await createPackage(s.d, admin, pkg("Storm", [r.id]), true);
  const input: TemplateInput = { name: "Roof A", division: "gutters", tiered: false, notes: null, ballparkDefault: false, lines: [{ ...gutterLines[0] }] };
  assert.equal(await code(updateTemplate(s.tdeps, admin, r.id, input)), "in_use");
  assert.match(await message(updateTemplate(s.tdeps, admin, r.id, input)), /its trade can't change/);
  // Changing anything else is fine.
  assert.equal(await code(updateTemplate(s.tdeps, admin, r.id, { ...input, division: "roofing", name: "Roof A2", lines: [{ ...roofLines[0] }] })), "ok");
});

// ---------- Applying a package ----------
async function storm(s: ReturnType<typeof setup>, over: { tieredRoof?: boolean } = {}) {
  const r = over.tieredRoof
    ? await s.tmpl("Roof G/B/B", "roofing", [line({ tier: "good", productId: "shg" }), line({ tier: "better", productId: "shg", auto: spec("roof_squares", { factor: 3 }) }), line({ tier: "best", productId: "shg", auto: spec("roof_squares", { factor: 4 }) })], { tiered: true })
    : await s.tmpl("Roof A", "roofing", [...roofLines, line({ kind: "labor", description: "Install", unit: "sq", unitCostCents: null, auto: spec("roof_squares") })]);
  const g = await s.tmpl("Gutters", "gutters", [...gutterLines, line({ productId: "gone" }), line({ kind: "labor", description: "Downspout extensions", unit: "ea", unitCostCents: 3_000, qtyMode: "site", auto: null })]);
  return createPackage(s.d, admin, pkg("Storm", [r.id, g.id]), true);
}
async function saveRoofLines(s: ReturnType<typeof setup>, tier: Tier = "good") {
  await s.scopes.saveScope("j1", computeScope({ division: "roofing", tier, title: "Mine", targetMarginBps: 3500, items: [{ kind: "misc", description: "Tear-off", unit: "ea", unitCostCents: 50_000, quantity: 1 }] }, catalog, ["roofing", "gutters"]));
}

test("apply: a trade with lines asks first; skip leaves it alone, the other trade is filled by its template", async () => {
  const s = setup();
  await s.measure();
  const p = await storm(s);
  await saveRoofLines(s);
  const err = await fillFromPackage(s.fill, est, { jobId: "j1", packageId: p.id, tier: "good" }).catch((e) => e);
  assert.equal(err.code, "needs_choice");
  assert.deepEqual(err.divisions, ["roofing"]);

  const out = await fillFromPackage(s.fill, est, { jobId: "j1", packageId: p.id, tier: "good", choices: { roofing: "skip" } });
  assert.deepEqual(out.trades.map((t) => [t.division, t.action, t.replace]), [["roofing", "skipped", false], ["gutters", "filled", false]]);
  assert.equal(out.trades[0].result, null);
  const gut = out.trades[1].result!;
  assert.equal(gut.template.name, "Gutters");
  assert.equal(gut.tiers[0].tier, "good");
  assert.equal(gut.tiers[0].items[0].productId, "gut");
  assert.equal(gut.tiers[0].items[0].quantity, 10); // 100 ft of eaves / 10 ft a piece, from the newest measurements
  // Nothing about the scope was saved: roofing still has only the estimator's own line.
  const saved = await s.scopes.listScopes("j1");
  assert.deepEqual(saved.map((x) => [x.division, x.items.length]), [["roofing", 1]]);
});

test("apply: replace fills the trade and tells the builder to replace that tier's lines", async () => {
  const s = setup();
  await s.measure();
  const p = await storm(s);
  await saveRoofLines(s);
  const out = await fillFromPackage(s.fill, est, { jobId: "j1", packageId: p.id, tier: "better", choices: { roofing: "replace" } });
  assert.deepEqual(out.trades.map((t) => [t.division, t.action, t.replace]), [["roofing", "filled", true], ["gutters", "filled", false]]);
  // Not tiered: both templates fill the tier the estimator is on.
  assert.deepEqual(out.trades.map((t) => t.result!.tiers.map((x) => x.tier)), [["better"], ["better"]]);
  assert.equal(out.trades[0].result!.tiers[0].items[0].quantity, 60); // 20 squares x 3 bundles
});

test("apply: a tiered template fills Good/Better/Best, a non-tiered one the tier the estimator is on", async () => {
  const s = setup();
  await s.measure();
  const p = await storm(s, { tieredRoof: true });
  const out = await fillFromPackage(s.fill, est, { jobId: "j1", packageId: p.id, tier: "best" });
  assert.deepEqual(out.trades.map((t) => t.result!.tiers.map((x) => x.tier)), [["good", "better", "best"], ["best"]]);
});

// An insurance job's roofing Good is the carrier's imported Xactimate estimate (PR #19): it changes only by importing a
// revised estimate, so neither a package nor a single template ever fills it.
async function carrierRoofGood(s: ReturnType<typeof setup>) {
  await saveRoofLines(s, "good");
  const good = s.scopes.scopes.find((x) => x.division === "roofing" && x.tier === "good")!;
  (good as { pricing?: string }).pricing = "carrier";
}

test("apply: a tiered template fills Better and Best but never the carrier's Xactimate Good", async () => {
  const s = setup();
  await s.measure();
  const p = await storm(s, { tieredRoof: true });
  await carrierRoofGood(s);
  const out = await fillFromPackage(s.fill, est, { jobId: "j1", packageId: p.id, tier: "good", choices: { roofing: "replace" } });
  const roofTrade = out.trades[0];
  assert.equal(roofTrade.action, "filled");
  assert.deepEqual(roofTrade.result!.tiers.map((x) => x.tier), ["better", "best"]);
  assert.deepEqual(roofTrade.result!.carrierKept, ["good"]);
  assert.ok(roofTrade.result!.leftOut.every((l) => l.tier !== "good"));
  assert.deepEqual(out.summary[0].carrierKept, ["good"]);
  assert.deepEqual(out.summary[0].tiers, ["better", "best"]);
  assert.equal(out.trades[1].action, "filled");
});

test("apply: a non-tiered template on the carrier's tier skips that trade and says why; a single template is refused", async () => {
  const s = setup();
  await s.measure();
  const p = await storm(s);
  await carrierRoofGood(s);
  const out = await fillFromPackage(s.fill, est, { jobId: "j1", packageId: p.id, tier: "good", choices: { roofing: "replace" } });
  assert.deepEqual(out.trades.map((t) => [t.division, t.action, t.replace]), [["roofing", "skipped", false], ["gutters", "filled", false]]);
  assert.deepEqual(out.summary[0].carrierKept, ["good"]);
  assert.equal(out.summary[0].linesAdded, 0);
  const roofTemplateId = (await getPackage(s.packages, est, p.id)).items.find((i) => i.division === "roofing")!.templateId;
  assert.equal(await code(fillFromTemplate(s.fill, est, { jobId: "j1", templateId: roofTemplateId, division: "roofing", tier: "good" })), "carrier_priced");
  // Better is not the carrier's: the same template fills it.
  const better = await fillFromTemplate(s.fill, est, { jobId: "j1", templateId: roofTemplateId, division: "roofing", tier: "better" });
  assert.deepEqual(better.tiers.map((x) => x.tier), ["better"]);
  assert.deepEqual(better.carrierKept, []);
});

test("apply: a family-line template on an insurance job fills Better and Best with the family, never the carrier's Good", async () => {
  const s = setup();
  await s.measure();
  s.scopes.families = [{ id: "fam", name: "Malarkey Highlander shingles", unit: "sq", costCents: 12_320, usable: true, specialOrder: false, members: [{ id: "hl-sg", sku: "HL-SG", name: "MALARKEY HIGHLANDER STORM GRAY" }] }];
  const fam = (tier: Tier, factor: number) => line({ tier, productId: null, familyId: "fam", auto: spec("roof_squares", { factor }) } as Partial<TemplateLine>);
  const r = await s.tmpl("Roof family G/B/B", "roofing", [fam("good", 1), fam("better", 1), fam("best", 1)], { tiered: true });
  const p = await createPackage(s.d, admin, pkg("Insurance roof", [r.id]), true);
  await carrierRoofGood(s);

  const out = await fillFromPackage(s.fill, est, { jobId: "j1", packageId: p.id, tier: "good", choices: { roofing: "replace" } });
  const roof = out.trades[0].result!;
  assert.deepEqual(roof.tiers.map((x) => x.tier), ["better", "best"]);
  assert.deepEqual(roof.carrierKept, ["good"]);
  for (const t of roof.tiers) {
    assert.deepEqual(t.items.map((i) => [i.familyId, i.productId ?? null, i.quantity]), [["fam", null, 20]], t.tier); // 20 squares
  }
  // The builder gets the family so it can price the lines (its highest color's cost), and no color SKU.
  assert.deepEqual(roof.families.map((f) => f.id), ["fam"]);
  assert.deepEqual(roof.products, []);

  // A single "Start from template" with the same tiered template, started on the carrier's Good: Better and Best only.
  const one = await fillFromTemplate(s.fill, est, { jobId: "j1", templateId: r.id, division: "roofing", tier: "good" });
  assert.deepEqual(one.tiers.map((x) => x.tier), ["better", "best"]);
  assert.deepEqual(one.carrierKept, ["good"]);
  assert.deepEqual(one.families.map((f) => f.id), ["fam"]);
  // The carrier's Good is untouched: still its own single line.
  const good = (await s.scopes.listScopes("j1")).find((x) => x.division === "roofing" && x.tier === "good")!;
  assert.deepEqual([good.pricing, good.items.length], ["carrier", 1]);
});

test("apply: a trade the job doesn't list is added only once the estimator confirms it", async () => {
  const s = setup(["roofing"]);
  await s.measure();
  const p = await storm(s);
  const err = await fillFromPackage(s.fill, est, { jobId: "j1", packageId: p.id, tier: "good" }).catch((e) => e);
  assert.equal(err.code, "needs_trades");
  assert.deepEqual(err.divisions, ["gutters"]);
  assert.deepEqual(s.added, []);

  // Skipping it: not added, not filled.
  const skipped = await fillFromPackage(s.fill, est, { jobId: "j1", packageId: p.id, tier: "good", choices: { gutters: "skip" } });
  assert.deepEqual(skipped.trades.map((t) => t.action), ["filled", "skipped"]);
  assert.deepEqual(s.added, []);

  const out = await fillFromPackage(s.fill, est, { jobId: "j1", packageId: p.id, tier: "good", addDivisions: ["gutters"] });
  assert.deepEqual(s.added, ["gutters"]);
  assert.deepEqual(out.addedDivisions, ["gutters"]);
  assert.deepEqual(out.trades.map((t) => t.action), ["filled", "filled"]);
  assert.equal(out.summary[1].added, true);
});

test("apply: every question is checked before a trade is added", async () => {
  const s = setup(["roofing"]);
  const p = await storm(s);
  await saveRoofLines(s);
  // Gutters confirmed, but roofing (which has lines) has no answer: nothing is added.
  const err = await fillFromPackage(s.fill, est, { jobId: "j1", packageId: p.id, tier: "good", addDivisions: ["gutters"] }).catch((e) => e);
  assert.equal(err.code, "needs_choice");
  assert.deepEqual(s.added, []);
});

test("apply: roles, the job's estimator, someone else's package and a signed contract", async () => {
  const s = setup();
  const p = await storm(s);
  for (const u of others) assert.equal(await code(fillFromPackage(s.fill, u, { jobId: "j1", packageId: p.id, tier: "good" })), "forbidden", u.role);
  assert.equal(await code(fillFromPackage(s.fill, est2, { jobId: "j1", packageId: p.id, tier: "good" })), "forbidden");
  assert.equal(await code(fillFromPackage(s.fill, admin, { jobId: "j1", packageId: p.id, tier: "good" })), "ok");
  const theirs = await createPackage(s.d, est2, pkg("Est2's", [p.items[0].templateId]), false);
  assert.equal(await code(fillFromPackage(s.fill, est, { jobId: "j1", packageId: theirs.id, tier: "good" })), "not_found");
  s.contracts.signed = true;
  assert.equal(await code(fillFromPackage(s.fill, est, { jobId: "j1", packageId: p.id, tier: "good" })), "contract_signed");
});

test("summary: per trade, lines added and what was left out (no product, no rate, needs measurement, on site)", async () => {
  const s = setup();
  const p = await storm(s);
  // No measurements yet: measured lines are kept blank.
  const out = await fillFromPackage(s.fill, est, { jobId: "j1", packageId: p.id, tier: "good" });
  assert.deepEqual(out.summary, [
    { division: "roofing", action: "filled", added: false, linesAdded: 1, tiers: ["good"], leftOut: [{ tier: "good", label: "Install", reason: "no_rate" }], carrierKept: [], needsMeasurement: 1, enterOnSite: 0 },
    { division: "gutters", action: "filled", added: false, linesAdded: 2, tiers: ["good"], leftOut: [{ tier: "good", label: "Product", reason: "no_product" }], carrierKept: [], needsMeasurement: 1, enterOnSite: 1 },
  ]);
  assert.deepEqual(packageSummary([{ division: "siding", templateName: "x", action: "skipped", replace: false, result: null }]), [
    { division: "siding", action: "skipped", added: false, linesAdded: 0, tiers: [], leftOut: [], carrierKept: [], needsMeasurement: 0, enterOnSite: 0 },
  ]);
});
