import { test } from "node:test";
import assert from "node:assert/strict";
import { jobAccess } from "../src/lib/jobs/access.ts";
import type { JobOverviewData } from "../src/lib/jobs/types.ts";
import type { Role } from "../src/lib/auth/roles.ts";

const job = (over: Partial<JobOverviewData> = {}): JobOverviewData => ({
  id: "j1", jobNumber: 7, jobType: "retail", stage: "in_production", divisions: ["roofing"], needsReview: false,
  estimatorId: "est", estimatorName: "Eve", productionManagerId: null, customer: { name: "Pat Smith", phone: "4175550101" },
  address: { street: "1 Oak St", city: "West Plains", state: "MO", zip: "65775" }, contractCents: 800_000, hasSpecialOrder: false,
  depositRequiredCents: 400_000, depositPaidCents: 400_000, collectedCents: 400_000, contractSigned: true, materialsOrdered: true,
  poReference: "PO1", trades: [{ division: "roofing", status: "in_production", crewLeaderId: "crew", installDate: "2026-12-10" }],
  punchTotal: 0, punchOpen: 0, hasLiveInvoice: false, ...over,
});
const U = (role: Role, id: string = role) => ({ id, role });
const keys = (a: ReturnType<typeof jobAccess>) => a.tabs.map((t) => t.key);

test("admin sees everything for a job in production", () => {
  const a = jobAccess(U("admin"), job(), [], []);
  assert.deepEqual([a.canView, a.canSeeCustomer, a.canSeeMoney], [true, true, true]);
  assert.deepEqual(keys(a), ["scope", "contract", "production", "payments", "costs"]);
});

test("the job's estimator sees money; another estimator sees nothing", () => {
  const own = jobAccess(U("estimator", "est"), job(), [], []);
  assert.deepEqual([own.canView, own.canSeeMoney, own.canWrite], [true, true, true]);
  const other = jobAccess(U("estimator", "someone"), job(), [], []);
  assert.equal(other.canView, false);
  assert.deepEqual(keys(other), []);
});

test("crew leader: only their confirmed trade, no customer, no money, only the production tab", () => {
  const a = jobAccess(U("crew_leader", "crew"), job(), [], []);
  assert.deepEqual([a.canView, a.canSeeCustomer, a.canSeeMoney], [true, false, false]);
  assert.deepEqual(keys(a), ["production"]);
  assert.equal(jobAccess(U("crew_leader", "other"), job(), [], []).canView, false);
  const notConfirmed = job({ trades: [{ division: "roofing", status: "proposed", crewLeaderId: "crew", installDate: null }] });
  assert.equal(jobAccess(U("crew_leader", "crew"), notConfirmed, [], []).canView, false);
});

test("production manager: their division from contract onward, no money except the job's Costs tab", () => {
  const a = jobAccess(U("production_manager", "pm"), job(), ["pm"], ["roofing"]);
  assert.deepEqual([a.canView, a.canSeeCustomer, a.canSeeMoney], [true, true, false]);
  assert.deepEqual(keys(a), ["scope", "contract", "production", "costs"]);
  assert.equal(jobAccess(U("production_manager", "pm"), job({ stage: "scope_presented", trades: [] }), ["pm"], ["roofing"]).canView, false, "before contract");
  assert.equal(jobAccess(U("production_manager", "pm2"), job(), [], ["gutters"]).canView, false, "another division");
});

test("CSR and accounting can open every job; accounting sees money, CSR does not", () => {
  const csr = jobAccess(U("csr"), job({ stage: "new_lead" }), [], []);
  assert.deepEqual([csr.canView, csr.canSeeCustomer, csr.canSeeMoney], [true, true, false]);
  assert.deepEqual(keys(csr), []);
  const acct = jobAccess(U("accounting"), job({ stage: "closeout_punchlist" }), [], []);
  assert.deepEqual([acct.canView, acct.canSeeMoney], [true, true]);
  assert.ok(keys(acct).includes("closeout") && keys(acct).includes("payments") && !keys(acct).includes("scope"));
});

test("tabs only appear once the stage reaches them", () => {
  assert.deepEqual(keys(jobAccess(U("admin"), job({ stage: "inspected" }), [], [])), ["scope"]);
  assert.deepEqual(keys(jobAccess(U("admin"), job({ stage: "scope_presented" }), [], [])), ["scope", "contract"]);
  assert.ok(keys(jobAccess(U("admin"), job({ stage: "closeout_punchlist" }), [], [])).includes("closeout"));
});
