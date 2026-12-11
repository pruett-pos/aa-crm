// Importing an Xactimate estimate: roles, review checks, applying to the insurance scope, mapping memory, supplements.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AuthUser } from "../src/lib/auth/store.ts";
import type { Role } from "../src/lib/auth/roles.ts";
import type { Division } from "../src/lib/rules.ts";
import { MemoryXactimateStore } from "../src/lib/xactimate/memory-store.ts";
import {
  applyEstimate, deleteMappingAsAdmin, importEstimate, loadReview, saveMappingAsAdmin, XactimateError, type ApplyInput, type XactDeps,
} from "../src/lib/xactimate/service.ts";
import { matchKey } from "../src/lib/xactimate/mapping.ts";
import type { StoredEstimate } from "../src/lib/xactimate/store.ts";
import { fakeXactimatePdf, lineRcv, SAMPLE_FAKE, type FakeEstimate } from "./helpers/xactimate-pdf.ts";

const user = (id: string, role: Role): AuthUser => ({ id, fullName: id, email: `${id}@x.test`, role, active: true });
const admin = user("admin-1", "admin");
const est = user("est-1", "estimator");
const JOB = "job-1";

function setup(o: { jobType?: string; divisions?: Division[]; contractSigned?: boolean } = {}) {
  const store = new MemoryXactimateStore();
  store.jobs.set(JOB, {
    access: { id: JOB, stage: "claim_approved", divisions: o.divisions ?? ["roofing", "gutters"], estimatorId: est.id, productionManagerId: "pm-1" },
    jobType: o.jobType ?? "insurance", contractSigned: o.contractSigned ?? false, claimNumber: null,
  });
  store.products = [
    { id: "p-shingle", sku: "SHG", name: "Laminated shingle", unit: "bundle", retailCents: 4_000, costCents: 3_500, specialOrder: false, active: true },
    { id: "p-gutter", sku: "GUT", name: "5in gutter", unit: "lf", retailCents: 300, costCents: 250, specialOrder: false, active: true },
  ];
  store.labor = [{ description: "Shingle install", unit: "sq", unitCostCents: 9_000 }, { description: "Tear off", unit: "sq", unitCostCents: 4_000 }];
  const cleared: string[] = [];
  const audits: string[] = [];
  const d: XactDeps = {
    store,
    clearSelectionIfSelected: async (_j, div) => { cleared.push(div); },
    audit: async (_a, e) => { audits.push(e.action); },
  };
  return { store, d, cleared, audits };
}

async function upload(d: XactDeps, who: AuthUser = est, e: FakeEstimate = SAMPLE_FAKE) {
  return importEstimate(d, who, { jobId: JOB, fileName: "Jane Doe claim.pdf", bytes: await fakeXactimatePdf(e) });
}

/** A&A's cost for each line of the sample. */
const MAP: Record<string, ApplyInput["mappings"][number]["items"]> = {
  "Remove Laminated - comp. shingle rfg. - w/out felt": [{ kind: "labor", description: "Tear off", unit: "sq", unitCostCents: 4_000, factor: 1 }],
  "Laminated - comp. shingle rfg. - w/out felt": [{ kind: "material", productId: "p-shingle", factor: 3 }, { kind: "labor", description: "Shingle install", unit: "sq", unitCostCents: 9_000, factor: 1 }],
  "R&R Gutter / downspout - aluminum - up to 5\"": [{ kind: "material", productId: "p-gutter", factor: 1 }, { kind: "labor", description: "Gutter labor", unit: "lf", unitCostCents: 300, factor: 1 }],
};

function inputFrom(e: StoredEstimate, over: Partial<ApplyInput> = {}): ApplyInput {
  return {
    estimateName: e.estimateName ?? "x", claimNumber: e.claimNumber, summary: e.summary,
    lines: e.lines.map((l) => ({
      lineNo: l.lineNo, section: l.section, description: l.description, quantity: l.quantity!, unit: l.unit!, unitPriceCents: l.unitPriceCents!,
      taxCents: l.taxCents!, opCents: l.opCents!, rcvCents: l.rcvCents!, depreciationCents: l.depreciationCents!, acvCents: l.acvCents!, note: l.note,
    })),
    mappings: [...new Set(e.lines.map((l) => l.description))].map((desc) => ({ matchKey: matchKey(desc), items: MAP[desc] ?? [], noCost: !MAP[desc] })),
    sectionTrades: [{ matchKey: "roof", division: "roofing" }, { matchKey: "gutters", division: "gutters" }, { matchKey: "debris removal", division: "roofing" }],
    acknowledgeMismatches: false, replaceHandBuilt: false,
    ...over,
  };
}
const totalRcv = (e: FakeEstimate) => e.sections.flatMap((s) => s.lines).reduce((s, l) => s + lineRcv(l), 0);

test("roles: only admin and the job's own estimator can import, review and apply; only on insurance jobs", async () => {
  const { d } = setup();
  for (const who of [user("csr", "csr"), user("pm-1", "production_manager"), user("crew", "crew_leader"), user("acct", "accounting"), user("est-2", "estimator")]) {
    await assert.rejects(upload(d, who), (e: XactimateError) => e.code === "forbidden", who.role);
  }
  const e = await upload(d, est);
  await assert.rejects(loadReview(d, user("est-2", "estimator"), JOB, e.id), (x: XactimateError) => x.code === "forbidden");
  await assert.rejects(applyEstimate(d, user("acct", "accounting"), JOB, e.id, inputFrom(e)), (x: XactimateError) => x.code === "forbidden");
  await assert.doesNotReject(loadReview(d, admin, JOB, e.id));

  const retail = setup({ jobType: "retail" });
  await assert.rejects(upload(retail.d, est), (x: XactimateError) => x.code === "not_insurance");
});

test("roles: the mapping table in Settings is admin only", async () => {
  const { d } = setup();
  const m = { description: "Drip edge", unit: "LF", items: [], noCost: true };
  await assert.rejects(saveMappingAsAdmin(d, est, m), (x: XactimateError) => x.code === "forbidden");
  await saveMappingAsAdmin(d, admin, m);
  await assert.rejects(deleteMappingAsAdmin(d, est, "drip edge"), (x: XactimateError) => x.code === "forbidden");
  await deleteMappingAsAdmin(d, admin, "drip edge");
});

test("upload: refuses a file that is not a PDF; keeps the PDF and stores a draft for review", async () => {
  const { d, store } = setup();
  await assert.rejects(importEstimate(d, est, { jobId: JOB, fileName: "x.pdf", bytes: new TextEncoder().encode("hello") }), (x: XactimateError) => x.code === "not_pdf");
  const e = await upload(d);
  assert.equal(e.status, "draft");
  assert.equal(e.revision, 1);
  assert.ok((await store.getPdf(JOB, e.id))!.byteLength > 0);
  assert.equal(store.scopes.length, 0, "nothing changes on the job before review");
});

test("apply: revenue = the carrier's RCV as priced, cost = the mapped A&A cost; claim figures saved", async () => {
  const { d, store, cleared } = setup();
  const e = await upload(d);
  const r = await applyEstimate(d, est, JOB, e.id, inputFrom(e));
  assert.deepEqual(r.scopesReplaced.sort(), ["gutters", "roofing"]);
  const roof = store.scopes.find((s) => s.division === "roofing")!;
  const gutters = store.scopes.find((s) => s.division === "gutters")!;
  assert.equal(roof.pricing, "carrier");
  assert.equal(roof.saleCents + gutters.saleCents, totalRcv(SAMPLE_FAKE), "sale = RCV");
  // Gutters: 146 LF of gutter at $2.50 + 146 LF of labor at $3.00.
  assert.equal(gutters.costCents, 146 * 250 + 146 * 300);
  // Roofing: tear-off 24.67 sq x $40 + shingles ceil(27.33 x 3) = 82 bundles x $35 + install 27.33 sq x $90; other lines no cost.
  assert.equal(roof.costCents, Math.round(24.67 * 4_000) + 82 * 3_500 + Math.round(27.33 * 9_000));
  assert.deepEqual(store.claims.get(JOB), {
    rcvCents: e.summary.rcvCents, acvCents: e.summary.acvCents, depreciationCents: e.summary.depreciationCents, deductibleCents: 100_000, claimNumber: "TEST-0001",
  });
  assert.deepEqual(cleared.sort(), ["gutters", "roofing"], "a replaced package is no longer chosen");
  assert.equal(r.supplement, null);
  await assert.rejects(applyEstimate(d, est, JOB, e.id, inputFrom(e)), (x: XactimateError) => x.code === "already_applied");
});

test("apply: every line must be mapped or marked no cost; every number filled in", async () => {
  const { d } = setup();
  const e = await upload(d);
  const unmapped = inputFrom(e, { mappings: [] });
  await assert.rejects(applyEstimate(d, est, JOB, e.id, unmapped), (x: XactimateError) => x.code === "unmapped");
  const g = await upload(d, est, { ...SAMPLE_FAKE, garbleLine: { lineNo: 4, text: "4. Drip edge 212.40 LF ??" } });
  const garbled = (await loadReview(d, est, JOB, g.id));
  assert.deepEqual(garbled.check.unreadableLines, [3]);
});

test("mismatch: a summary that does not add up must be confirmed before applying", async () => {
  const { d } = setup();
  const e = await upload(d, est, { ...SAMPLE_FAKE, summaryOverride: { rcv: 1_000_000 } });
  const review = await loadReview(d, est, JOB, e.id);
  assert.ok(review.check.summaryMismatches.length > 0);
  await assert.rejects(applyEstimate(d, est, JOB, e.id, inputFrom(e)), (x: XactimateError) => x.code === "mismatch");
  await applyEstimate(d, est, JOB, e.id, inputFrom(e, { acknowledgeMismatches: true }));
});

test("mapping memory: the next import maps itself; an estimator does not overwrite a remembered mapping, an admin does", async () => {
  const { d, store } = setup();
  const first = await upload(d);
  await applyEstimate(d, est, JOB, first.id, inputFrom(first));
  const key = matchKey("Laminated - comp. shingle rfg. - w/out felt");
  assert.deepEqual(store.mappings.get(key)!.items, MAP["Laminated - comp. shingle rfg. - w/out felt"]);

  const second = await upload(d);
  const review = await loadReview(d, est, JOB, second.id);
  assert.ok(review.suggestions.every((s) => s.mapping !== null), "every line maps automatically");
  assert.deepEqual(review.sections.map((s) => s.division), ["roofing", "gutters", "roofing"]);
  // Apply sending no mappings at all: the remembered ones are used.
  const changed = [{ matchKey: key, items: [{ kind: "material" as const, productId: "p-shingle", factor: 4 }], noCost: false }];
  await applyEstimate(d, est, JOB, second.id, inputFrom(second, { mappings: changed }));
  assert.equal((store.mappings.get(key)!.items[0] as { factor: number }).factor, 3, "an estimator's change applies to this job only");

  const third = await upload(d);
  await applyEstimate(d, admin, JOB, third.id, inputFrom(third, { mappings: changed }));
  assert.equal((store.mappings.get(key)!.items[0] as { factor: number }).factor, 4, "an admin's change is remembered");
});

test("sections land on trades; a gutter section on a roofing-only job goes to roofing by default", async () => {
  const { d } = setup({ divisions: ["roofing"] });
  const e = await upload(d);
  const r = await loadReview(d, est, JOB, e.id);
  assert.deepEqual(r.sections.map((s) => [s.name, s.division, s.remembered]), [["Roof", "roofing", true], ["Gutters", "roofing", false], ["Debris Removal", "roofing", true]]);
  await assert.rejects(applyEstimate(d, est, JOB, e.id, inputFrom(e)), (x: XactimateError) => x.code === "invalid_trade");
});

test("supplement: a revised estimate shows added, removed and changed lines and the RCV difference, and is recorded", async () => {
  const { d, store } = setup();
  const first = await upload(d);
  await applyEstimate(d, est, JOB, first.id, inputFrom(first));

  const revised: FakeEstimate = {
    ...SAMPLE_FAKE,
    sections: [
      { name: "Roof", lines: [
        ...SAMPLE_FAKE.sections[0].lines.slice(0, 3),
        { ...SAMPLE_FAKE.sections[0].lines[3], quantity: 230, taxCents: 1_700, opCents: 15_600, depreciationCents: 4_300 },
        SAMPLE_FAKE.sections[0].lines[4],
        { description: "Step flashing", quantity: 40, unit: "LF", unitPriceCents: 1_052, taxCents: 210, opCents: 8_460, depreciationCents: 600 },
      ] },
      { name: "Gutters", lines: SAMPLE_FAKE.sections[1].lines },
    ],
  };
  const second = await upload(d, est, revised);
  assert.equal(second.revision, 2);
  const review = await loadReview(d, est, JOB, second.id);
  assert.equal(review.previousRevision, 1);
  assert.deepEqual(review.diff!.added.map((a) => a.description), ["Step flashing"]);
  assert.deepEqual(review.diff!.removed.map((a) => a.description), ["Haul debris - per pickup truck load - including dump fees"]);
  assert.deepEqual(review.diff!.changed.map((c) => [c.description, c.before.quantity, c.after.quantity]), [["Drip edge", 212.4, 230]]);
  assert.equal(review.diff!.rcvDiffCents, totalRcv(revised) - totalRcv(SAMPLE_FAKE));

  const r = await applyEstimate(d, est, JOB, second.id, inputFrom(second));
  assert.equal(r.supplement!.amountCents, totalRcv(revised) - totalRcv(SAMPLE_FAKE));
  assert.match(r.supplement!.description, /revision 2: 1 added, 1 removed, 1 changed, RCV \+\$/);
  assert.equal(store.supplements.length, 1);
  assert.equal(store.scopes.filter((s) => s.pricing === "carrier").reduce((s, x) => s + x.saleCents, 0), totalRcv(revised));
});

test("contract signed: the first import is refused; a revision records the claim and supplement but leaves the signed scope", async () => {
  const signedFirst = setup({ contractSigned: true });
  const e0 = await upload(signedFirst.d);
  await assert.rejects(applyEstimate(signedFirst.d, est, JOB, e0.id, inputFrom(e0)), (x: XactimateError) => x.code === "contract_signed");

  const { d, store } = setup();
  const first = await upload(d);
  await applyEstimate(d, est, JOB, first.id, inputFrom(first));
  const before = JSON.stringify(store.scopes);
  store.jobs.get(JOB)!.contractSigned = true;
  const revised = { ...SAMPLE_FAKE, sections: SAMPLE_FAKE.sections.slice(0, 2) };
  const second = await upload(d, est, revised);
  const r = await applyEstimate(d, est, JOB, second.id, inputFrom(second));
  assert.equal(r.scopeLocked, true);
  assert.equal(JSON.stringify(store.scopes), before, "the signed scope is unchanged");
  assert.equal(store.supplements.length, 1);
  assert.equal(store.claims.get(JOB)!.rcvCents, second.summary.rcvCents);
});

test("a hand-built Good package of the same trade is replaced only when confirmed", async () => {
  const { d, store } = setup();
  store.scopes.push({ jobId: JOB, division: "roofing", tier: "good", pricing: "margin", items: [{}], saleCents: 1, costCents: 1, title: "Mine" });
  const e = await upload(d);
  assert.deepEqual((await loadReview(d, est, JOB, e.id)).replacesHandBuilt, ["roofing"]);
  await assert.rejects(applyEstimate(d, est, JOB, e.id, inputFrom(e)), (x: XactimateError) => x.code === "would_replace");
  await applyEstimate(d, est, JOB, e.id, inputFrom(e, { replaceHandBuilt: true }));
  assert.equal(store.scopes.find((s) => s.division === "roofing")!.pricing, "carrier");
});

test("a carrier scope's A&A cost lines never reach the customer: contract/presentation lines and roles without margin", async () => {
  const { customerLines, toView } = await import("../src/lib/scopes/service.ts");
  const { presentationView } = await import("../src/lib/contracts/present.ts");
  const scope = {
    id: "s1", division: "roofing" as const, tier: "good" as const, title: "Claim", targetMarginBps: 0, pricing: "carrier" as const, selected: false,
    saleCents: 10_000, costCents: 4_000, marginBps: 6_000,
    items: [
      { kind: "carrier" as const, sortOrder: 0, productId: null, description: "Laminated shingle rfg.", quantity: 1, unitCostCents: 0, unitPriceCents: 10_000, color: null, unit: "sq" },
      { kind: "material" as const, sortOrder: 1, productId: "p", description: "Shingle bundle", quantity: 3, unitCostCents: 1_000, unitPriceCents: 0, color: null, unit: null },
      { kind: "labor" as const, sortOrder: 2, productId: null, description: "Install", quantity: 1, unitCostCents: 1_000, unitPriceCents: 0, color: null, unit: "sq" },
    ],
  };
  assert.deepEqual(customerLines(scope).map((i) => i.description), ["Laminated shingle rfg."]);
  assert.deepEqual(customerLines({ ...scope, pricing: "margin" }).length, 3, "a normal scope shows every line");
  const opts = { isOwnJobEstimator: false, estimatorOwnTruck: false };
  assert.deepEqual(toView(scope, "crew_leader", opts).items.map((i) => i.kind), ["carrier"]);
  assert.equal(toView(scope, "admin", opts).items.length, 3, "people who may see cost see the cost lines");
  const shown = presentationView([scope], [{ division: "roofing", selectedTier: null }] as never);
  assert.deepEqual(shown[0].options[0].included.map((i) => i.description), ["Laminated shingle rfg."]);
});
