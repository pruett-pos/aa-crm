// Session 15: job costs on the memory store. Who sees the Costs tab, adding a cost by hand, the duplicate rule, and the
// reviewer's actions (apply, split, move, void), each audited. Fixtures are made up ("Test Customer", "123 Test St").
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryCostStore } from "../src/lib/costs/memory-store.ts";
import { CostError, addCost, applyReceipt, closeReceipt, costView, reallocate, setCostAccounts, voidReceipt, type Audit } from "../src/lib/costs/logic.ts";
import { costRights } from "../src/lib/costs/rights.ts";
import { canSeeReceiptFile } from "../src/lib/costs/access.ts";
import type { AuditEntry } from "../src/lib/audit/index.ts";
import type { CostActor, NewReceipt, ReceiptFields } from "../src/lib/costs/types.ts";
import { ROLES, type Role } from "../src/lib/auth/roles.ts";

const A = (role: Role, id: string = role): CostActor => ({ id, role, email: `${id}@example.test` });
const admin = A("admin"), acct = A("accounting"), pm = A("production_manager", "pm"), otherPm = A("production_manager", "pm2");
const est = A("estimator", "est"), otherEst = A("estimator", "est2");

const fields = (over: Partial<ReceiptFields> = {}): ReceiptFields => ({
  supplier: "srs", supplierName: "Fake Supply", invoiceNumber: "INV-100", invoiceDate: "2026-12-04", poNumber: null, jobReference: null,
  shipTo: "123 Test St, Testville 70000", customerName: "Test Customer", subtotalCents: 100000, taxCents: 9500, totalCents: 109500, kindHint: "material", ...over,
});
const pending = (over: Partial<ReceiptFields> = {}): NewReceipt => ({
  ...fields(over), source: "email", file: null, emailMessageId: "m1", suggestedDivision: "roofing", matchConfidence: 50, matchReason: "weak",
  suggestions: [], extraction: null, createdBy: null, lines: [],
});

function setup() {
  const store = new MemoryCostStore();
  store.jobs.set("j1", { id: "j1", jobNumber: 1, stage: "production_scheduled", divisions: ["roofing", "gutters"], estimatorId: "est", productionManagerId: null, contractCents: 2_000_000, customerId: "c1" });
  store.jobs.set("j2", { id: "j2", jobNumber: 2, stage: "contract_signed", divisions: ["siding"], estimatorId: "est2", productionManagerId: null, contractCents: 1_000_000, customerId: "c2" });
  store.pm.set("pm", ["roofing"]);
  store.pm.set("pm2", ["siding"]);
  store.plan.set("j1", [{ division: "roofing", materialCents: 600_000, laborCents: 400_000, otherCents: 0 }, { division: "gutters", materialCents: 100_000, laborCents: 50_000, otherCents: 0 }]);
  const audits: { actor: CostActor | null; entry: AuditEntry }[] = [];
  const audit: Audit = async (actor, entry) => { audits.push({ actor, entry }); };
  return { store, audits, audit };
}
const code = (c: string) => (e: unknown) => e instanceof CostError && e.code === c;

test("Costs tab rights: admin, accounting and the job's PM see all; own estimator totals only; crew and CSR never", () => {
  const job = { divisions: ["roofing" as const], productionManagerId: null, estimatorId: "est" };
  assert.deepEqual(costRights(admin, job, []), { canView: true, canSeeDetail: true, canAdd: true, canManage: true });
  assert.deepEqual(costRights(acct, job, []), { canView: true, canSeeDetail: true, canAdd: true, canManage: true });
  assert.deepEqual(costRights(pm, job, ["roofing"]), { canView: true, canSeeDetail: true, canAdd: true, canManage: false });
  assert.equal(costRights(otherPm, job, ["siding"]).canView, false, "a PM of another trade");
  assert.equal(costRights(A("production_manager", "named"), { ...job, productionManagerId: "named" }, []).canView, true, "the job's named PM");
  assert.deepEqual(costRights(est, job, []), { canView: true, canSeeDetail: false, canAdd: false, canManage: false });
  assert.equal(costRights(otherEst, job, []).canView, false);
  for (const r of ROLES.filter((x) => x === "crew_leader" || x === "csr")) assert.equal(costRights(A(r), job, []).canView, false, r);
});

test("adding a cost by hand: planned vs actual, real margin from costs entered so far, audited", async () => {
  const { store, audits, audit } = setup();
  await addCost(store, pm, "j1", { fields: fields(), division: "roofing", kind: "material", file: null }, audit);
  const v = await costView(store, admin, "j1");
  const roof = v.trades.find((t) => t.division === "roofing")!;
  assert.equal(roof.planned.totalCents, 1_000_000);
  assert.equal(roof.actualCents, 109_500, "total with tax");
  assert.equal(roof.varianceCents, 109_500 - 1_000_000);
  assert.equal(v.totals.actualCents, 109_500);
  assert.equal(v.totals.actualMarginBps, Math.round(((2_000_000 - 109_500) / 2_000_000) * 10000));
  assert.equal(v.costs!.length, 1);
  assert.equal(audits[0].entry.action, "cost.created");
  assert.match(audits[0].entry.summary, /Fake Supply invoice INV-100 \(\$1095\.00\) to job 1, roofing/);

  const mine = await costView(store, est, "j1");
  assert.equal(mine.costs, null, "the estimator gets totals, no receipts");
  assert.equal(mine.totals.actualCents, 109_500);
  await assert.rejects(costView(store, otherEst, "j1"), code("forbidden"));
  await assert.rejects(costView(store, A("csr"), "j1"), code("forbidden"));
  await assert.rejects(addCost(store, est, "j1", { fields: fields({ invoiceNumber: "X" }), division: "roofing", kind: "material", file: null }, audit), code("forbidden"));
  await assert.rejects(addCost(store, pm, "j1", { fields: fields({ invoiceNumber: "Y" }), division: "siding", kind: "material", file: null }, audit), code("division_not_on_job"));
  await assert.rejects(addCost(store, pm, "j1", { fields: fields({ invoiceNumber: "Z", totalCents: 1 }), division: "roofing", kind: "material", file: null }, audit), code("totals_dont_add_up"));
});

test("a supplier's invoice number counts once: case and spaces don't make a new one", async () => {
  const { store, audit } = setup();
  await addCost(store, admin, "j1", { fields: fields({ invoiceNumber: "INV 100" }), division: "roofing", kind: "material", file: null }, audit);
  for (const n of ["inv100", "INV100", " Inv 1 00 "]) {
    await assert.rejects(addCost(store, admin, "j2", { fields: fields({ invoiceNumber: n }), division: "siding", kind: "material", file: null }, audit), code("duplicate_invoice"), n);
  }
  await addCost(store, admin, "j2", { fields: fields({ invoiceNumber: "INV 100", supplier: "abc" }), division: "siding", kind: "material", file: null }, audit);
  assert.equal((await costView(store, admin, "j2")).totals.actualCents, 109_500, "another supplier's same number is fine");
});

test("a credit (negative total) lowers the actual cost", async () => {
  const { store, audit } = setup();
  await addCost(store, admin, "j1", { fields: fields(), division: "roofing", kind: "material", file: null }, audit);
  await addCost(store, admin, "j1", { fields: fields({ invoiceNumber: "CM-1", subtotalCents: -10000, taxCents: -950, totalCents: -10950 }), division: "roofing", kind: "material", file: null }, audit);
  assert.equal((await costView(store, admin, "j1")).totals.actualCents, 98_550);
});

test("review: apply with corrected fields, split between jobs, not a job cost, void; each audited", async () => {
  const { store, audits, audit } = setup();
  const r1 = await store.createReceipt(pending(), [], null);
  assert.ok(r1.ok);
  if (!r1.ok) return;
  await applyReceipt(store, pm, r1.receiptId, { fields: fields({ poNumber: "PO-9" }), parts: [{ jobId: "j1", division: "roofing", kind: "material", totalCents: 109500 }] }, audit);
  assert.deepEqual(audits.map((a) => a.entry.action), ["receipt.fields_corrected", "cost.applied"]);
  await assert.rejects(applyReceipt(store, pm, r1.receiptId, { parts: [{ jobId: "j1", division: "roofing", kind: "material", totalCents: 109500 }] }, audit), code("not_waiting"));

  const r2 = await store.createReceipt(pending({ invoiceNumber: "INV-200", suggestedDivision: null } as Partial<ReceiptFields>), [], null);
  if (!r2.ok) return;
  await assert.rejects(applyReceipt(store, acct, r2.receiptId, { parts: [{ jobId: "j1", division: "roofing", kind: "material", totalCents: 50000 }, { jobId: "j2", division: "siding", kind: "material", totalCents: 50000 }] }, audit), code("split_doesnt_add_up"));
  await applyReceipt(store, acct, r2.receiptId, { parts: [{ jobId: "j1", division: "roofing", kind: "material", totalCents: 59500 }, { jobId: "j2", division: "siding", kind: "material", totalCents: 50000 }] }, audit);
  assert.equal(audits.at(-1)!.entry.action, "cost.split");
  const [c2] = (await store.jobCosts("j2"));
  assert.equal(c2.totalCents, 50000);
  assert.equal(c2.subtotalCents + c2.taxCents, 50000, "tax is shared out by amount and still adds up");

  const r3 = await store.createReceipt(pending({ invoiceNumber: "STMT-1" }), [], null);
  const r4 = await store.createReceipt(pending({ invoiceNumber: "TEST-1" }), [], null);
  if (!r3.ok || !r4.ok) return;
  await assert.rejects(closeReceipt(store, otherPm, r3.receiptId, "not_a_job_cost", null, audit), code("forbidden"), "siding PM can't review a roofing receipt");
  await closeReceipt(store, pm, r3.receiptId, "not_a_job_cost", "statement", audit);
  await closeReceipt(store, pm, r4.receiptId, "void", null, audit);
  assert.deepEqual(audits.slice(-2).map((a) => a.entry.action), ["receipt.not_a_job_cost", "receipt.voided"]);
  assert.equal((await store.receiptsToReview()).length, 0);
});

test("move and void applied costs: admin and accounting only; void needs a reason and flags a bill already in QuickBooks", async () => {
  const { store, audits, audit } = setup();
  const { receiptId } = await addCost(store, pm, "j1", { fields: fields(), division: "roofing", kind: "material", file: null }, audit);
  await assert.rejects(reallocate(store, pm, receiptId, [{ jobId: "j2", division: "siding", kind: "material", totalCents: 109500 }], audit), code("forbidden"));
  await reallocate(store, acct, receiptId, [{ jobId: "j2", division: "siding", kind: "material", totalCents: 109500 }], audit);
  assert.equal(audits.at(-1)!.entry.action, "cost.moved");
  assert.equal((await costView(store, admin, "j1")).totals.actualCents, 0);
  assert.equal((await costView(store, admin, "j2")).totals.actualCents, 109500);

  await assert.rejects(voidReceipt(store, admin, receiptId, " ", audit), code("reason_required"));
  store.billRows.get(receiptId)!.qboBillId = "qbo-1";
  await assert.rejects(reallocate(store, admin, receiptId, [{ jobId: "j1", division: "roofing", kind: "material", totalCents: 109500 }], audit), code("bill_in_quickbooks"));
  const out = await voidReceipt(store, admin, receiptId, "entered twice", audit);
  assert.equal(out.billFlagged, true);
  assert.equal(store.billRows.get(receiptId)!.status, "void_needed");
  assert.equal(audits.at(-1)!.entry.action, "cost.voided");
  assert.equal((await costView(store, admin, "j2")).totals.actualCents, 0);
});

test("the receipt file: reviewers while it waits, then whoever sees the job's receipts", async () => {
  const { store, audit } = setup();
  const r = await store.createReceipt(pending(), [], null);
  if (!r.ok) return;
  assert.ok(await canSeeReceiptFile(store, pm, r.receiptId));
  assert.ok(!(await canSeeReceiptFile(store, otherPm, r.receiptId)));
  assert.ok(!(await canSeeReceiptFile(store, est, r.receiptId)), "estimators never see receipts");
  await applyReceipt(store, admin, r.receiptId, { parts: [{ jobId: "j2", division: "siding", kind: "material", totalCents: 109500 }] }, audit);
  assert.ok(await canSeeReceiptFile(store, otherPm, r.receiptId), "now on the siding PM's job");
  assert.ok(!(await canSeeReceiptFile(store, pm, r.receiptId)));
});

test("Settings > Job costs: admin only, only changes audited", async () => {
  const { store, audits, audit } = setup();
  await assert.rejects(setCostAccounts(store, acct, { material: "Job Materials" }, audit), code("forbidden"));
  await setCostAccounts(store, admin, { material: "  Job   Materials ", labor: "" }, audit);
  assert.deepEqual(store.accounts, { material: "Job Materials" });
  assert.equal(audits.at(-1)!.entry.action, "settings.cost_accounts_updated");
  await setCostAccounts(store, admin, { material: "Job Materials" }, audit);
  assert.equal(audits.length, 1, "no change, no audit");
});

test("no selected scope means no planned margin shown (not 100%)", async () => {
  const { store, audit } = setup();
  await addCost(store, admin, "j2", { fields: fields(), division: "siding", kind: "material", file: null }, audit);
  const v = await costView(store, admin, "j2");
  assert.equal(v.totals.plannedCents, 0);
  assert.equal(v.totals.plannedMarginBps, null);
  assert.equal(v.totals.actualMarginBps, Math.round(((1_000_000 - 109_500) / 1_000_000) * 10000));
});
