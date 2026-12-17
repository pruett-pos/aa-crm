import { test } from "node:test";
import assert from "node:assert/strict";
import { nextStep, canAdvanceStage, type NextStepFacts } from "../src/lib/jobs/next-step.ts";
import { checkAdvance } from "../src/lib/jobs/advance.ts";
import { JOB_STAGES } from "../src/lib/jobs/stage-display.ts";
import { DEPOSIT_THRESHOLD_CENTS, depositRequiredCents } from "../src/lib/rules.ts";
import { ROLES, type Role } from "../src/lib/auth/roles.ts";
import { en } from "../src/i18n/en.ts";

const facts = (over: Partial<NextStepFacts> = {}): NextStepFacts => ({
  id: "j1", jobType: "retail", estimatorId: "est", needsReview: false, contractCents: 800_000, hasSpecialOrder: false,
  depositPaidCents: 0, materialsOrdered: false, trades: [], punchTotal: 0, punchOpen: 0, hasLiveInvoice: false, ...over,
});
const U = (role: Role, id: string = role) => ({ id, role });
const est = U("estimator", "est");
const step = (stage: string, over: Partial<NextStepFacts> = {}, user = est, pm: Parameters<typeof nextStep>[0]["pmDivisions"] = []) =>
  nextStep({ stage, user, facts: facts(over), pmDivisions: pm });

test("every stage is handled, and only the finished ones have no next step", () => {
  const done = new Set(["paid_in_full", "lost", "cancelled_after_approval"]);
  for (const stage of JOB_STAGES) {
    const r = nextStep({ stage, user: U("admin"), facts: facts({ jobType: "insurance" }) });
    if (done.has(stage)) assert.equal(r, null, stage);
    else { assert.ok(r, `${stage} has a next step`); assert.ok(r.label.length > 0 && !r.label.includes("_"), stage); }
  }
  assert.equal(step("something_new"), null);
});

test("examples from the brief", () => {
  assert.equal(step("appointment_set")?.label, "Start inspection");
  assert.equal(step("inspected")?.label, "Build packages");
  assert.equal(step("scope_presented")?.label, "Get contract signed");
  assert.equal(step("contract_signed", { contractCents: 800_000 })?.label, "Collect deposit");
  assert.equal(step("invoiced")?.label, "Record payment");
  assert.equal(step("depreciation_pending")?.label, "Record depreciation check");
});

test("early stages: appointment_set advances to inspected; retail inspected goes to the scope builder", () => {
  const a = step("appointment_set")!;
  assert.deepEqual([a.advanceTo, a.href, a.canAct], ["inspected", null, true]);
  const b = step("inspected")!;
  assert.deepEqual([b.advanceTo, b.href, b.canAct], [null, "/jobs/j1/scope", true]);
  assert.equal(step("claim_approved")?.href, "/jobs/j1/scope");
  assert.equal(step("scope_presented")?.href, "/jobs/j1/scope#contract");
});

test("insurance branch: contingency, claim approval, then packages", () => {
  const ins = { jobType: "insurance" as const };
  const a = step("inspected", ins)!;
  assert.deepEqual([a.label, a.advanceTo], ["Record signed contingency agreement", "contingency_signed"]);
  const b = step("contingency_signed", ins)!;
  assert.deepEqual([b.label, b.advanceTo], ["Record claim approval", "claim_approved"]);
  const c = step("claim_approved", ins)!;
  assert.deepEqual([c.label, c.href], ["Build packages", "/jobs/j1/scope"]);
  assert.equal(step("inspected", { jobType: "condition_report" }), null);
});

test("deposit rule: over $5,000 or a special order needs a deposit, exactly $5,000 does not", () => {
  const at = (cents: number, over: Partial<NextStepFacts> = {}) => step("contract_signed", { contractCents: cents, ...over })!.label;
  assert.equal(DEPOSIT_THRESHOLD_CENTS, 500_000);
  assert.equal(at(500_000), "Order materials");
  assert.equal(at(500_001), "Collect deposit");
  assert.equal(at(300_000, { hasSpecialOrder: true }), "Collect deposit");
  assert.equal(at(300_000), "Order materials");
  // Covered deposit: the rule's own number, then one cent short.
  const need = depositRequiredCents(800_000, false);
  assert.equal(at(800_000, { depositPaidCents: need }), "Order materials");
  assert.equal(at(800_000, { depositPaidCents: need - 1 }), "Collect deposit");
  assert.equal(step("contract_signed", { contractCents: null })!.label, "Order materials");
  assert.equal(step("deposit_collected")!.label, "Order materials");
  assert.equal(step("contract_signed", { contractCents: 800_000 })!.href, "/jobs/j1/payments");
});

test("who can act: others see what is next and who owns it, with no link", () => {
  const csr = step("scope_presented", {}, U("csr"))!;
  assert.deepEqual([csr.canAct, csr.href, csr.ownedBy], [false, null, "estimator"]);
  const other = step("scope_presented", {}, U("estimator", "someone-else"))!;
  assert.equal(other.canAct, false);
  assert.equal(step("scope_presented", {}, U("admin"))!.canAct, true);
  assert.equal(step("appointment_set", {}, U("csr"))!.canAct, false, "stage changes are estimator/admin only");
  assert.equal(step("contract_signed", {}, U("accounting"))!.canAct, true, "office can record the deposit");
  assert.equal(step("contract_signed", {}, U("accounting"))!.href, "/jobs/j1/payments");
  assert.equal(step("contract_signed", {}, U("production_manager"))!.canAct, false);
  assert.equal(step("invoiced", {}, U("production_manager"))!.canAct, false);
  assert.equal(step("invoiced", {}, U("accounting"))!.canAct, true);
  assert.equal(step("invoiced", {}, est)!.canAct, true);
  assert.equal(step("invoiced", {}, U("estimator", "x"))!.canAct, false);
});

test("production: propose, confirm, start, finish, by the right people", () => {
  const trade = (status: string, crew: string | null = null, division = "roofing" as const) => ({ division, status, crewLeaderId: crew });
  assert.equal(step("materials_ordered", { trades: [trade("not_scheduled")] })!.label, "Propose install dates");
  const confirm = (u: ReturnType<typeof U>, pm: ("roofing" | "siding")[] = []) =>
    step("materials_ordered", { trades: [trade("proposed")] }, u, pm)!;
  assert.equal(confirm(U("production_manager", "pm"), ["roofing"]).canAct, true);
  assert.equal(confirm(U("production_manager", "pm"), ["siding"]).canAct, false);
  assert.equal(confirm(est).canAct, false);
  assert.equal(confirm(est).ownedBy, "production_manager");

  const sched = { trades: [trade("scheduled", "crew")] };
  assert.equal(step("scheduled", sched, U("crew_leader", "crew"))!.canAct, true);
  assert.equal(step("scheduled", sched, U("crew_leader", "other"))!.canAct, false);
  assert.equal(step("scheduled", sched, U("production_manager", "pm"), ["roofing"])!.label, "Start the work");
  assert.equal(step("in_production", { trades: [trade("in_production", "crew")] }, U("crew_leader", "crew"))!.label, "Finish the work");
  assert.equal(step("in_production", { trades: [trade("in_production", "crew")] }, U("crew_leader", "crew"))!.href, "/jobs/j1/production");
});

test("closeout: start list, finish it, send invoice (office), then record payment", () => {
  assert.equal(step("closeout_punchlist", { punchTotal: 0 })!.label, "Start the punchlist");
  assert.equal(step("closeout_punchlist", { punchTotal: 5, punchOpen: 2 })!.label, "Finish the punchlist");
  const inv = step("closeout_punchlist", { punchTotal: 5, punchOpen: 0 }, U("accounting"))!;
  assert.deepEqual([inv.label, inv.canAct, inv.href], ["Send the invoice", true, "/jobs/j1/closeout"]);
  assert.equal(step("closeout_punchlist", { punchTotal: 5, punchOpen: 0 }, est)!.canAct, false);
  assert.equal(step("closeout_punchlist", { punchTotal: 5, punchOpen: 0, hasLiveInvoice: true })!.label, "Record payment");
});

test("advance: only the allowed early moves, by admin or the job's estimator", () => {
  const job = { stage: "appointment_set", jobType: "retail", estimatorId: "est" };
  assert.deepEqual(checkAdvance(est, job, "inspected"), { ok: true });
  assert.deepEqual(checkAdvance(U("admin"), job, "inspected"), { ok: true });
  assert.deepEqual(checkAdvance(U("csr"), job, "inspected"), { ok: false, error: "forbidden" });
  assert.deepEqual(checkAdvance(U("estimator", "x"), job, "inspected"), { ok: false, error: "forbidden" });
  assert.deepEqual(checkAdvance(est, job, "contract_signed"), { ok: false, error: "not_allowed" });
  assert.deepEqual(checkAdvance(est, { ...job, stage: "inspected" }, "contingency_signed"), { ok: false, error: "not_allowed" }, "retail has no contingency");
  assert.deepEqual(checkAdvance(est, { stage: "inspected", jobType: "insurance", estimatorId: "est" }, "contingency_signed"), { ok: true });
  assert.deepEqual(checkAdvance(est, { stage: "contingency_signed", jobType: "insurance", estimatorId: "est" }, "claim_approved"), { ok: true });
  assert.deepEqual(checkAdvance(est, { stage: "contingency_signed", jobType: "insurance", estimatorId: "est" }, "appointment_set"), { ok: false, error: "not_allowed" });
  assert.deepEqual(checkAdvance(est, { stage: "scope_presented", jobType: "retail", estimatorId: "est" }, "contract_signed"), { ok: false, error: "not_allowed" });
  assert.equal(canAdvanceStage(U("production_manager"), { estimatorId: "est" }), false);
});

test("a job booked as 'not sure' asks the estimator to confirm the type before anything else", () => {
  for (const stage of ["appointment_set", "inspected"]) {
    const mine = step(stage, { jobTypeUnconfirmed: true })!;
    assert.deepEqual([mine.label, mine.confirmJobType, mine.canAct, mine.href, mine.advanceTo], ["Confirm job type", true, true, null, null], stage);
    assert.equal(nextStep({ stage, user: U("admin"), facts: facts({ jobTypeUnconfirmed: true }) })?.canAct, true, "admin can");
    const other = nextStep({ stage, user: U("estimator", "someone-else"), facts: facts({ jobTypeUnconfirmed: true }) })!;
    assert.deepEqual([other.canAct, other.ownedBy], [false, "estimator"], "another estimator sees who owns it");
    assert.equal(nextStep({ stage, user: U("csr"), facts: facts({ jobTypeUnconfirmed: true }) })?.canAct, false);
  }
});

test("once confirmed (or never unsure) the normal steps return; the flag only matters at appointment and inspection", () => {
  assert.equal(step("appointment_set", { jobTypeUnconfirmed: false })?.label, "Start inspection");
  assert.equal(step("inspected", { jobTypeUnconfirmed: false })?.label, "Build packages");
  assert.equal(step("inspected", { jobType: "insurance", jobTypeUnconfirmed: false })?.label, "Record signed contingency agreement");
  assert.equal(step("new_lead", { jobTypeUnconfirmed: true })?.label, "Book the appointment");
  assert.equal(step("scope_presented", { jobTypeUnconfirmed: true })?.label, "Get contract signed");
});

test("every next-step label comes from en.ts (so it can be translated)", () => {
  const known = new Set<string>(Object.values(en.nextStepLabels));
  const seen = new Set<string>();
  const variants: Partial<NextStepFacts>[] = [
    {}, { jobType: "insurance" }, { jobType: "condition_report" }, { needsReview: true }, { jobTypeUnconfirmed: true },
    { contractCents: null }, { depositPaidCents: 10_000_000 }, { trades: [{ division: "roofing", status: "not_scheduled", crewLeaderId: null }] },
    { trades: [{ division: "roofing", status: "proposed", crewLeaderId: null }] },
    { punchTotal: 3, punchOpen: 1 }, { punchTotal: 3, punchOpen: 0 }, { punchTotal: 3, punchOpen: 0, hasLiveInvoice: true },
  ];
  for (const stage of JOB_STAGES) for (const role of ROLES) for (const v of variants) {
    const r = nextStep({ stage, user: U(role, "est"), facts: facts(v), pmDivisions: ["roofing"] });
    if (!r) continue;
    assert.ok(known.has(r.label), `"${r.label}" (${stage}) is not in en.nextStepLabels`);
    seen.add(r.label);
  }
  assert.deepEqual([...known].filter((l) => !seen.has(l)), [], "every label in en.nextStepLabels is used");
});
