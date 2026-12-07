import { test } from "node:test";
import assert from "node:assert/strict";
import { loadHome, type HomeDeps } from "../src/lib/home/service.ts";
import type { HomeStore } from "../src/lib/home/types.ts";
import type { JobOverviewData, JobOverviewStore } from "../src/lib/jobs/types.ts";
import type { Role } from "../src/lib/auth/roles.ts";

const NOW = new Date("2026-12-02T18:00:00Z"); // Wednesday noon, Central
const DAY = 86_400_000;
const ref = (n: number, over = {}) => ({ jobId: `j${n}`, jobNumber: n, stage: "contract_signed", jobType: "retail" as const, address: `${n} Oak St`, customerName: `Pat ${n}`, ...over });
const facts = (n: number, over: Partial<JobOverviewData> = {}): JobOverviewData => ({
  id: `j${n}`, jobNumber: n, jobType: "retail", stage: "contract_signed", divisions: ["roofing"], needsReview: false, estimatorId: "est", estimatorName: "E",
  productionManagerId: null, customer: { name: "P", phone: null }, address: { street: "1", city: "c", state: "MO", zip: "1" }, contractCents: 800_000,
  hasSpecialOrder: false, depositRequiredCents: 400_000, depositPaidCents: 0, collectedCents: 0, contractSigned: true, materialsOrdered: false,
  poReference: null, trades: [], punchTotal: 0, punchOpen: 0, hasLiveInvoice: false, ...over,
});

function setup(factList: JobOverviewData[] = [], pmDivs: ("roofing" | "siding")[] = []) {
  const calls: string[] = [];
  const rec = <T>(name: string, value: T) => async () => { calls.push(name); return value; };
  const home: HomeStore = {
    contractDrafts: rec("contractDrafts", [{ ...ref(1, { stage: "scope_presented" }), draftCreatedAt: new Date(NOW.getTime() - 5 * DAY) }]),
    depositCandidates: rec("depositCandidates", [{ ...ref(2), contractCents: 800_000, hasSpecialOrder: false, depositPaidCents: 0, since: new Date(NOW.getTime() - 3 * DAY) }]),
    overdueInvoiceCandidates: rec("overdueInvoiceCandidates", []),
    depreciationJobs: rec("depreciationJobs", []),
    openJobActivity: async (scope) => { calls.push(`openJobActivity:${scope.kind}`); return [{ ...ref(3), lastActivityAt: new Date(NOW.getTime() - 20 * DAY) }]; },
    pmCandidates: rec("pmCandidates", [{ ...ref(4, { stage: "materials_ordered" }), since: NOW }]),
    reviewQueueCount: rec("reviewQueueCount", 2),
    latestPruettRun: rec("latestPruettRun", null),
    companycamErrorJobs: rec("companycamErrorJobs", []),
    hoverErrorJobs: rec("hoverErrorJobs", []),
    appointmentsNear: async (_a, id) => { calls.push(`appointmentsNear:${id ?? "all"}`); return [{ ...ref(5, { stage: "appointment_set" }), appointmentAt: new Date("2026-12-02T15:00:00Z"), phone: "417", estimatorName: "E" }]; },
    openJobsForEstimator: rec("openJobsForEstimator", [{ ...ref(2), createdAt: NOW }, { ...ref(9, { stage: "paid_in_full" }), createdAt: NOW }]),
    wonByEstimator: rec("wonByEstimator", [{ jobId: "j2", contractCents: 1_000_000, wonAt: new Date("2026-12-01T18:00:00Z") }]),
    monthlyGoalCents: rec("monthlyGoalCents", 4_000_000),
    crewTrades: rec("crewTrades", [{ jobId: "j6", jobNumber: 6, division: "roofing" as const, status: "scheduled", installDate: "2026-12-02", address: "6 Oak St" }]),
  };
  const map = new Map(factList.map((f) => [f.id, f]));
  const overview = {
    getOverview: async (id: string) => map.get(id) ?? null,
    getOverviews: async (ids: string[]) => { calls.push("getOverviews"); return new Map(ids.flatMap((i) => (map.has(i) ? [[i, map.get(i)!] as const] : []))); },
    pmDivisions: async () => pmDivs,
    advanceStage: async () => true,
    confirmJobType: async () => true,
  } as JobOverviewStore;
  const deps: HomeDeps = { home, overview, commissionUnpaidCents: async (id, through) => { calls.push(`commission:${id}:${through}`); return 123_400; } };
  return { deps, calls };
}
const user = (role: Role, id = "u1") => ({ id, role });

test("admin: every group is built, and listed jobs carry their next step", async () => {
  const { deps } = setup([facts(1, { stage: "scope_presented" }), facts(2), facts(3)]);
  const v = await loadHome(deps, user("admin"), NOW);
  assert.equal(v.kind, "attention");
  if (v.kind !== "attention") return;
  assert.equal(v.groups.length, 9);
  const by = (k: string) => v.groups.find((g) => g.key === k)!;
  assert.equal(by("contractsUnsigned").items[0].nextStep?.label, "Get contract signed");
  assert.equal(by("depositsDue").items[0].nextStep?.label, "Collect deposit");
  assert.equal(by("staleJobs").count, 1);
  assert.equal(by("reviewQueue").count, 2);
});

test("accounting never runs the sales or sync queries; production manager never runs a money query", async () => {
  const acct = setup([facts(2), facts(3)]);
  await loadHome(acct.deps, user("accounting"), NOW);
  assert.ok(!acct.calls.includes("contractDrafts") && !acct.calls.includes("latestPruettRun") && !acct.calls.includes("reviewQueueCount"));
  assert.ok(acct.calls.includes("depositCandidates"));

  const pm = setup([facts(3), facts(4, { stage: "materials_ordered", materialsOrdered: true, trades: [{ division: "roofing", status: "proposed", crewLeaderId: null, installDate: "2026-12-09" }] })], ["roofing"]);
  const v = await loadHome(pm.deps, user("production_manager", "pm"), NOW);
  for (const q of ["depositCandidates", "overdueInvoiceCandidates", "depreciationJobs", "contractDrafts", "latestPruettRun", "companycamErrorJobs", "reviewQueueCount"]) {
    assert.ok(!pm.calls.includes(q), `PM must not run ${q}`);
  }
  assert.ok(pm.calls.includes("openJobActivity:pm"), "PM activity is limited to their divisions in the query");
  assert.ok(!pm.calls.includes("openJobActivity:all"));
  if (v.kind !== "attention") return assert.fail("attention");
  assert.deepEqual(v.groups.map((g) => g.key), ["waitingOnYou", "receiptsToReview", "materialListsOverdue", "staleJobs"]);
  assert.deepEqual(v.groups[0].items.map((i) => i.jobNumber), [4]);
  assert.equal(v.groups[0].items[0].nextStep?.label, "Confirm crew and install dates");
});

test("estimator: only their own appointments and jobs, with results and goal", async () => {
  const { deps, calls } = setup([facts(2)]);
  const v = await loadHome(deps, user("estimator", "est"), NOW);
  assert.ok(calls.includes("appointmentsNear:est"));
  assert.ok(calls.includes("commission:est:2026-12-02"));
  if (v.kind !== "estimator") return assert.fail("estimator");
  assert.equal(v.appointments.length, 1);
  assert.equal(v.openTotal, 1, "the paid-in-full job is not open");
  assert.equal(v.openJobs[0].step?.label, "Collect deposit");
  assert.equal(v.soldCents, 1_000_000);
  assert.deepEqual(v.goal, { pctBps: 2500, reached: false });
  assert.equal(v.commissionPendingCents, 123_400);
});

test("csr: appointments across all estimators plus the review queue count; crew leader: only their trades", async () => {
  const csr = setup();
  const v = await loadHome(csr.deps, user("csr"), NOW);
  assert.ok(csr.calls.includes("appointmentsNear:all"));
  if (v.kind !== "csr") return assert.fail("csr");
  assert.equal(v.reviewQueueCount, 2);
  assert.equal(v.appointments.length, 1);

  const crew = setup();
  const c = await loadHome(crew.deps, user("crew_leader", "crew"), NOW);
  assert.deepEqual(crew.calls, ["crewTrades"], "a crew leader's home touches nothing else");
  if (c.kind !== "crew") return assert.fail("crew");
  assert.deepEqual(c.today.map((t) => t.jobNumber), [6]);
  assert.deepEqual(c.thisWeek, []);
  assert.ok(!JSON.stringify(c).includes("Pat"), "no customer names on the crew home");
});

test("estimator: appointments carry the aerial summary when there is one; other roles never ask for it", async () => {
  const { deps, calls } = setup([facts(2)]);
  const asked: string[][] = [];
  deps.aerialSummaries = async (ids) => { asked.push(ids); return new Map([["j5", { squaresX10: 243, lowCents: 900_000, highCents: 1_500_000, confidence: "high" as const }]]); };
  const est = await loadHome(deps, user("estimator", "est"), NOW);
  if (est.kind !== "estimator") return assert.fail("estimator");
  assert.deepEqual(est.appointments[0].aerial, { squaresX10: 243, lowCents: 900_000, highCents: 1_500_000, confidence: "high" });
  assert.deepEqual(asked, [["j5"]]);
  const csr = await loadHome(deps, user("csr"), NOW);
  if (csr.kind !== "csr") return assert.fail("csr");
  assert.equal(csr.appointments[0].aerial, undefined);
  assert.equal(asked.length, 1, "CSR home did not ask for aerial data");
  // A failing aerial lookup never breaks the home screen.
  deps.aerialSummaries = async () => { throw new Error("db down"); };
  const again = await loadHome(deps, user("estimator", "est"), NOW);
  if (again.kind !== "estimator") return assert.fail("estimator");
  assert.equal(again.appointments[0].aerial, undefined);
  void calls;
});
