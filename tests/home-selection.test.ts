import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GROUPS_BY_ROLE, MAX_ITEMS_PER_GROUP, MAX_OPEN_JOBS, attachNextSteps, crewDays, filterWaitingOnPm, goalProgress,
  listedJobIds, openJobsFor, selectNeedsAttention, soldThisMonth, todaysAppointments,
} from "../src/lib/home/selection.ts";
import type { JobRef, AttentionData, CrewTradeRow } from "../src/lib/home/types.ts";
import type { JobOverviewData } from "../src/lib/jobs/types.ts";
import type { Role } from "../src/lib/auth/roles.ts";
import { ROLES } from "../src/lib/auth/roles.ts";

const DAY = 86_400_000;
// Wednesday 2026-12-02 12:00 in Central (18:00 UTC)
const NOW = new Date("2026-12-02T18:00:00Z");
const ago = (days: number, extraMs = 0) => new Date(NOW.getTime() - days * DAY - extraMs);
const ref = (n: number, over: Partial<JobRef> = {}): JobRef => ({
  jobId: `j${n}`, jobNumber: n, stage: "contract_signed", jobType: "retail", address: `${n} Oak St, West Plains`, customerName: `Pat ${n}`, ...over,
});
const ctx = (role: Role) => ({ role, userId: "u1" });
const group = (role: Role, data: AttentionData, key: string) => selectNeedsAttention(ctx(role), data, NOW).find((g) => g.key === key)!;

test("contracts not signed: only drafts older than 2 days (exactly 2 days is not enough)", () => {
  const g = group("admin", { contractDrafts: [
    { ...ref(1, { stage: "scope_presented" }), draftCreatedAt: ago(2) },
    { ...ref(2, { stage: "scope_presented" }), draftCreatedAt: ago(2, 60_000) },
    { ...ref(3, { stage: "scope_presented" }), draftCreatedAt: ago(5) },
    { ...ref(4, { stage: "lost" }), draftCreatedAt: ago(9) },
  ] }, "contractsUnsigned");
  assert.deepEqual(g.items.map((i) => i.jobNumber), [3, 2], "oldest first, closed jobs left out");
  assert.equal(g.count, 2);
  assert.match(g.items[0].note, /5 days/);
});

test("deposits: uses the rules.ts deposit rule (over $5,000 or a special order), and counts only what is still due", () => {
  const row = (n: number, contractCents: number | null, special: boolean, paid: number, daysAgo = 3) =>
    ({ ...ref(n), contractCents, hasSpecialOrder: special, depositPaidCents: paid, since: ago(daysAgo) });
  const g = group("admin", { deposits: [
    row(1, 500_000, false, 0),        // exactly $5,000: no deposit required
    row(2, 500_001, false, 0),        // over: 50% = $2,500.01 (rounded) due
    row(3, 300_000, true, 0),         // special order: deposit even though small
    row(4, 800_000, false, 400_000),  // covered
    row(5, 800_000, false, 399_999),  // one cent short
    row(6, null, false, 0),           // no contract total yet
    { ...row(7, 900_000, false, 0), stage: "deposit_collected" },
  ] }, "depositsDue");
  assert.deepEqual(g.items.map((i) => i.jobNumber).sort(), [2, 3, 5]);
  assert.match(g.items.find((i) => i.jobNumber === 3)!.note, /\$1,500\.00 deposit due/);
});

test("money groups are built only for roles that may see money, even if handed the data", () => {
  const data: AttentionData = {
    deposits: [{ ...ref(1), contractCents: 800_000, hasSpecialOrder: false, depositPaidCents: 0, since: ago(3) }],
    invoices: [{ ...ref(2, { stage: "invoiced" }), invoiceNumber: 1002, dueOn: "2026-01-01", contractCents: 100, collectedCents: 0 }],
  };
  for (const role of ["production_manager", "estimator", "csr", "crew_leader"] as Role[]) {
    const keys = selectNeedsAttention(ctx(role), data, NOW).map((g) => g.key);
    assert.ok(!keys.includes("depositsDue") && !keys.includes("invoicesPastDue"), role);
  }
  assert.match(group("accounting", data, "depositsDue").items[0].note, /\$4,000\.00/);
});

test("invoices: more than 30 days past due with money still owed; voided, paid or closed jobs excluded", () => {
  const inv = (n: number, dueOn: string, contract = 1_000_000, collected = 0, stage = "invoiced") =>
    ({ ...ref(n, { stage }), invoiceNumber: 1000 + n, dueOn, contractCents: contract, collectedCents: collected });
  // today is 2026-12-02: 30 days past due = 2026-11-02, 31 days = 2026-11-01
  const g = group("accounting", { invoices: [
    inv(1, "2026-11-02"), inv(2, "2026-11-01"), inv(3, "2026-10-01"),
    inv(4, "2026-10-01", 1_000_000, 1_000_000), inv(5, "2026-10-01", 1_000_000, 0, "paid_in_full"),
  ] }, "invoicesPastDue");
  assert.deepEqual(g.items.map((i) => i.jobNumber), [3, 2], "oldest due date first");
  assert.match(g.items[0].note, /Invoice 1003: \$10,000\.00 owed, 62 days past due/);
});

test("depreciation: only that stage, oldest first", () => {
  const g = group("admin", { depreciation: [
    { ...ref(1, { stage: "depreciation_pending" }), since: ago(3) },
    { ...ref(2, { stage: "depreciation_pending" }), since: ago(20) },
    { ...ref(3, { stage: "invoiced" }), since: ago(40) },
  ] }, "depreciation");
  assert.deepEqual(g.items.map((i) => i.jobNumber), [2, 1]);
});

test("sync errors: a failed Pruett run and CompanyCam link errors; a successful run shows nothing", () => {
  const failed = group("admin", { pruett: { status: "error", startedAt: ago(1), error: "Pruett feed returned 401", warning: null } }, "syncErrors");
  assert.equal(failed.count, 1);
  assert.equal(failed.items[0].href, "/settings/products");
  assert.match(failed.items[0].subtitle ?? "", /401/);
  assert.equal(group("admin", { pruett: { status: "ok", startedAt: ago(1), error: null, warning: "held 2 moves" } }, "syncErrors").count, 0);
  const cc = group("admin", { companycamErrors: [{ ...ref(8), error: "token rejected" }] }, "syncErrors");
  assert.equal(cc.items[0].href, "/jobs/j8");
  assert.equal(group("admin", {}, "syncErrors").count, 0);
});

test("no activity: open jobs idle for more than 14 days, oldest first; finished jobs never", () => {
  const g = group("admin", { activity: [
    { ...ref(1), lastActivityAt: ago(14) },
    { ...ref(2), lastActivityAt: ago(14, 60_000) },
    { ...ref(3), lastActivityAt: ago(30) },
    { ...ref(4, { stage: "paid_in_full" }), lastActivityAt: ago(90) },
    { ...ref(5, { stage: "lost" }), lastActivityAt: ago(90) },
  ] }, "staleJobs");
  assert.deepEqual(g.items.map((i) => i.jobNumber), [3, 2]);
});

test("review queue is a count with a link, and an empty queue shows no items", () => {
  assert.equal(group("admin", { reviewQueueCount: 3 }, "reviewQueue").count, 3);
  assert.equal(group("admin", { reviewQueueCount: 3 }, "reviewQueue").items[0].href, "/leads/review");
  assert.equal(group("admin", { reviewQueueCount: 0 }, "reviewQueue").items.length, 0);
});

test("which groups each role gets (money groups never reach a Production Manager)", () => {
  const keys = (r: Role) => selectNeedsAttention(ctx(r), {}, NOW).map((g) => g.key);
  assert.equal(keys("admin").length, 9);
  assert.ok(keys("admin").includes("receiptsOverdue") && !keys("admin").includes("receiptsToReview"));
  assert.deepEqual(keys("accounting"), ["depositsDue", "invoicesPastDue", "depreciation", "staleJobs"]);
  assert.deepEqual(keys("production_manager"), ["waitingOnYou", "receiptsToReview", "materialListsOverdue", "staleJobs"]);
  for (const r of ["csr", "estimator", "crew_leader"] as Role[]) assert.deepEqual(keys(r), []);
  for (const r of ROLES) assert.ok(r in GROUPS_BY_ROLE);
  const pm = GROUPS_BY_ROLE.production_manager as readonly string[];
  for (const k of ["depositsDue", "invoicesPastDue", "depreciation", "contractsUnsigned", "syncErrors"]) assert.ok(!pm.includes(k));
});

test("every group says what will show up when it is empty", () => {
  for (const g of selectNeedsAttention(ctx("admin"), {}, NOW)) { assert.equal(g.count, 0); assert.ok(g.empty.length > 20, g.key); assert.ok(g.title.length > 0); }
});

test("long lists are capped but keep the true count", () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ ...ref(i + 1), lastActivityAt: ago(20 + i) }));
  const g = group("admin", { activity: rows }, "staleJobs");
  assert.equal(g.count, 12);
  assert.equal(g.items.length, MAX_ITEMS_PER_GROUP);
  assert.equal(g.hiddenCount, 12 - MAX_ITEMS_PER_GROUP);
  assert.equal(g.items[0].jobNumber, 12, "the oldest is first");
});

// ---- next step attached from nextStep()
const facts = (n: number, over: Partial<JobOverviewData> = {}): JobOverviewData => ({
  id: `j${n}`, jobNumber: n, jobType: "retail", stage: "contract_signed", divisions: ["roofing"], needsReview: false, estimatorId: "u1", estimatorName: "E",
  productionManagerId: null, customer: { name: "P", phone: null }, address: { street: "1", city: "c", state: "MO", zip: "1" }, contractCents: 800_000,
  hasSpecialOrder: false, depositRequiredCents: 400_000, depositPaidCents: 0, collectedCents: 0, contractSigned: true, materialsOrdered: false,
  poReference: null, trades: [], punchTotal: 0, punchOpen: 0, hasLiveInvoice: false, ...over,
});

test("each listed job gets its Next step from nextStep(), and the right ids are loaded", () => {
  const groups = selectNeedsAttention(ctx("admin"), { deposits: [{ ...ref(1), contractCents: 800_000, hasSpecialOrder: false, depositPaidCents: 0, since: ago(3) }], reviewQueueCount: 2 }, NOW);
  assert.deepEqual(listedJobIds(groups), ["j1"]);
  const out = attachNextSteps(groups, { id: "a", role: "admin" }, new Map([["j1", facts(1)]]), []);
  const item = out.find((g) => g.key === "depositsDue")!.items[0];
  assert.equal(item.nextStep?.label, "Collect deposit");
  assert.equal(item.nextStep?.href, "/jobs/j1/payments");
  assert.equal(out.find((g) => g.key === "reviewQueue")!.items[0].nextStep, undefined);
});

test("Production Manager 'waiting on you': only jobs whose next step is theirs to do", () => {
  const pm = { id: "pm", role: "production_manager" as Role };
  const rows = [1, 2, 3].map((n) => ({ ...ref(n, { stage: "materials_ordered" }), since: ago(n) }));
  const f = new Map<string, JobOverviewData>([
    ["j1", facts(1, { stage: "materials_ordered", materialsOrdered: true, trades: [{ division: "roofing", status: "proposed", crewLeaderId: null, installDate: "2026-12-10" }] })], // confirm: PM
    ["j2", facts(2, { stage: "materials_ordered", materialsOrdered: true, trades: [{ division: "roofing", status: "not_scheduled", crewLeaderId: null, installDate: null }] })], // estimator proposes
    ["j3", facts(3, { stage: "materials_ordered", divisions: ["siding"], materialsOrdered: true, trades: [{ division: "siding", status: "proposed", crewLeaderId: null, installDate: "2026-12-10" }] })], // another division
  ]);
  assert.deepEqual(filterWaitingOnPm(rows, f, pm, ["roofing"]).map((r) => r.jobNumber), [1]);
  assert.deepEqual(filterWaitingOnPm(rows, f, pm, ["roofing", "siding"]).map((r) => r.jobNumber), [1, 3]);
});

// ---- appointments
test("today's appointments use company (Central) time and come in time order", () => {
  const appt = (n: number, iso: string, over: Partial<JobRef> = {}) => ({ ...ref(n, { stage: "appointment_set", ...over }), appointmentAt: new Date(iso), phone: "417-555-0101", estimatorName: "E" });
  const rows = [
    appt(1, "2026-12-02T21:30:00Z"),                        // 3:30 PM Central today
    appt(2, "2026-12-02T15:00:00Z"),                        // 9:00 AM today
    appt(3, "2026-12-03T05:30:00Z"),                        // 11:30 PM Dec 2 Central (already Dec 3 in UTC): still today
    appt(4, "2026-12-02T05:30:00Z"),                        // 11:30 PM Dec 1 Central: yesterday
    appt(5, "2026-12-03T06:30:00Z"),                        // 12:30 AM Dec 3 Central: tomorrow
    appt(6, "2026-12-02T16:00:00Z", { jobType: "condition_report" }),
    appt(7, "2026-12-02T17:00:00Z", { jobType: "insurance" }),
    appt(8, "2026-12-02T18:00:00Z", { stage: "lost" }),
  ];
  const out = todaysAppointments(rows, NOW);
  assert.deepEqual(out.map((a) => a.jobNumber), [2, 6, 7, 1, 3]);
  assert.equal(out[0].timeLabel, "9:00 AM");
  assert.deepEqual(out.map((a) => a.type), ["free_inspection", "condition_report", "insurance_inspection", "free_inspection", "free_inspection"]);
});

// ---- estimator
test("open jobs: closed ones left out, newest first, capped with the true total", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ ...ref(i + 1), createdAt: ago(i) }));
  rows.push({ ...ref(99, { stage: "paid_in_full" }), createdAt: ago(1) }, { ...ref(98, { stage: "lost" }), createdAt: ago(1) });
  const r = openJobsFor(rows);
  assert.equal(r.total, 30);
  assert.equal(r.jobs.length, MAX_OPEN_JOBS);
  assert.equal(r.jobs[0].jobNumber, 30);
});

test("sold this month counts contracts won in the current Central month only", () => {
  const won = (iso: string, cents: number) => ({ jobId: iso, contractCents: cents, wonAt: new Date(iso) });
  assert.equal(soldThisMonth([
    won("2026-12-01T07:00:00Z", 1_000_000),   // Dec 1, 1 AM Central: this month
    won("2026-12-01T05:30:00Z", 500_000),     // Nov 30, 11:30 PM Central: last month
    won("2026-11-15T12:00:00Z", 700_000),
    won("2026-12-02T12:00:00Z", 250_000),
  ], NOW), 1_250_000);
  assert.equal(soldThisMonth([], NOW), 0);
});

test("goal progress: none without a goal, partial, and capped at 100%", () => {
  assert.equal(goalProgress(1_000_000, null), null);
  assert.equal(goalProgress(1_000_000, 0), null);
  assert.deepEqual(goalProgress(2_500_000, 10_000_000), { pctBps: 2500, reached: false });
  assert.deepEqual(goalProgress(15_000_000, 10_000_000), { pctBps: 10_000, reached: true });
  assert.deepEqual(goalProgress(0, 10_000_000), { pctBps: 0, reached: false });
});

// ---- crew leader
const trade = (n: number, status: string, installDate: string | null): CrewTradeRow => ({ jobId: `j${n}`, jobNumber: n, division: "roofing", status, installDate, address: `${n} Oak St` });

test("crew leader: today, then the rest of this week (Mon-Sun); confirmed trades only", () => {
  // NOW is Wednesday 2026-12-02; the week ends Sunday 2026-12-06
  const { today, thisWeek } = crewDays([
    trade(1, "scheduled", "2026-12-02"),
    trade(2, "scheduled", "2026-12-04"),
    trade(3, "scheduled", "2026-12-06"),     // Sunday: still this week
    trade(4, "scheduled", "2026-12-07"),     // next Monday: not shown
    trade(5, "in_production", "2026-11-30"), // started earlier, still working: today
    trade(6, "proposed", "2026-12-02"),      // not confirmed: not theirs yet
    trade(7, "complete", "2026-12-02"),
    trade(8, "scheduled", "2026-12-01"),     // slipped past its date, not started: today, marked late
  ], NOW);
  assert.deepEqual(today.map((t) => t.jobNumber), [5, 8, 1]);
  assert.equal(today.find((t) => t.jobNumber === 8)!.late, true);
  assert.equal(today.find((t) => t.jobNumber === 1)!.late, false);
  assert.deepEqual(thisWeek.map((t) => t.jobNumber), [2, 3]);
});

test("crew week edges: on a Sunday there is no 'later this week'; on a Monday the whole week is ahead", () => {
  const rows = [trade(1, "scheduled", "2026-12-07"), trade(2, "scheduled", "2026-12-08")];
  const sunday = new Date("2026-12-06T18:00:00Z");
  assert.deepEqual(crewDays(rows, sunday).thisWeek, []);
  const monday = new Date("2026-12-07T18:00:00Z");
  assert.deepEqual(crewDays(rows, monday).today.map((t) => t.jobNumber), [1]);
  assert.deepEqual(crewDays(rows, monday).thisWeek.map((t) => t.jobNumber), [2]);
  // just after midnight UTC on Monday is still Sunday evening in Central
  assert.deepEqual(crewDays(rows, new Date("2026-12-07T03:00:00Z")).today, []);
});
