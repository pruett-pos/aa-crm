import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGE_SIZE, STALE_FOLLOWUP_DAYS, canSeeQueues, parseQueueKey, selectQueues, attachQueueNextSteps } from "../src/lib/queues/selection.ts";
import { loadQueues, logFollowUp, QueueError } from "../src/lib/queues/service.ts";
import { MemoryQueueStore } from "../src/lib/queues/memory-store.ts";
import type { QueueData, ReadyRow, OwedRow, DepreciationQueueRow } from "../src/lib/queues/types.ts";
import type { JobRef } from "../src/lib/home/types.ts";
import { ROLES } from "../src/lib/auth/roles.ts";

const DAY = 86_400_000;
const NOW = new Date("2026-12-02T18:00:00Z");
const ago = (d: number) => new Date(NOW.getTime() - d * DAY);
const ref = (n: number, over: Partial<JobRef> = {}): JobRef => ({
  jobId: `j${n}`, jobNumber: n, stage: "closeout_punchlist", jobType: "retail", address: `${n} Oak St, West Plains`, customerName: `Pat ${n}`, ...over,
});
const ready = (n: number, over: Partial<ReadyRow> = {}): ReadyRow => ({
  ...ref(n), contractSigned: true, itemsTotal: 3, itemsDone: 3, hasLiveInvoice: false, completedAt: null, completedByName: null, since: ago(n), ...over,
});
const owed = (n: number, dueOn: string, over: Partial<OwedRow> = {}): OwedRow => ({ ...ref(n, { stage: "invoiced" }), invoiceNumber: n, dueOn, contractCents: 1_000_000, collectedCents: 400_000, ...over });
const depr = (n: number, sinceDays: number, over: Partial<DepreciationQueueRow> = {}): DepreciationQueueRow => ({ ...ref(n, { stage: "depreciation_pending" }), since: ago(sinceDays), lastFollowUp: null, ...over });
const empty: QueueData = { ready: [], owed: [], depreciation: [], companycam: [], hover: [], pruett: null, quickbooks: [] };
const q = (data: Partial<QueueData>, key: string, page = 0) => selectQueues({ ...empty, ...data }, NOW, page).find((x) => x.key === key)!;

test("ready to invoice: finished, signed, no invoice, in closeout only", () => {
  const r = q({ ready: [
    ready(1), ready(2, { itemsDone: 2 }), ready(3, { itemsTotal: 0, itemsDone: 0 }), ready(4, { hasLiveInvoice: true }),
    ready(5, { contractSigned: false }), ready(6, { stage: "in_production" }),
  ] }, "ready");
  assert.deepEqual(r.items.map((i) => i.jobNumber), [1]);
});

test("ready to invoice: oldest completion first, crew sign-off shown", () => {
  const r = q({ ready: [ready(1, { completedAt: ago(1), completedByName: "Ivan" }), ready(2, { completedAt: ago(4), completedByName: "Oleg" })] }, "ready");
  assert.deepEqual(r.items.map((i) => i.jobNumber), [2, 1]);
  assert.match(r.items[0].note, /Crew completed .*Oleg/);
});

test("payments to post: only a balance, oldest due first, days past due", () => {
  const r = q({ owed: [
    owed(1, "2026-11-20"), owed(2, "2026-10-01"), owed(3, "2026-11-01", { collectedCents: 1_000_000 }),
    owed(4, "2026-12-10"), owed(5, "2026-09-01", { stage: "paid_in_full" }),
  ] }, "payments");
  assert.deepEqual(r.items.map((i) => i.jobNumber), [2, 1, 4]);
  assert.match(r.items[0].note, /\$6,000\.00 owed, 62 days past due/);
  assert.match(r.items[2].note, /not yet due/);
  assert.equal(r.items[0].flagged, true);
  assert.equal(r.items[1].flagged, false);
});

test("depreciation: longest wait first, last follow-up shown, stale flagged", () => {
  const touched = depr(2, 30, { lastFollowUp: { at: ago(3), byName: "Dana", note: "Carrier promised check" } });
  const r = q({ depreciation: [depr(1, 5), touched, depr(3, 20), depr(4, 40, { stage: "lost" })] }, "depreciation");
  assert.deepEqual(r.items.map((i) => i.jobNumber), [2, 3, 1]);
  assert.match(r.items[0].detail!, /Dana.*Carrier promised check/);
  assert.equal(r.items[0].flagged, false, "touched 3 days ago");
  assert.equal(r.items[1].flagged, true, "20 days, never followed up");
  assert.equal(r.items[2].flagged, false, "5 days");
  assert.ok(STALE_FOLLOWUP_DAYS === 14);
  assert.deepEqual(r.items.map((i) => i.action?.kind), ["logFollowUp", "logFollowUp", "logFollowUp"]);
  assert.match(r.items[1].detail!, /^Last follow-up|No follow-up/);
});

test("sync errors: QuickBooks first, then Pruett, then CompanyCam with retry; QuickBooks has no action", () => {
  const r = q({
    quickbooks: [{ id: "1", at: ago(1), error: "401" }],
    pruett: { startedAt: ago(2), error: "timeout" },
    companycam: [{ ...ref(7), error: "bad token" }, { ...ref(3), error: null }],
  }, "sync");
  assert.equal(r.count, 4);
  assert.deepEqual(r.items.map((i) => i.key), ["qbo:1", "pruett", "cc:j3", "cc:j7"]);
  assert.deepEqual(r.items.map((i) => i.action?.kind), [undefined, undefined, "retryCompanyCam", "retryCompanyCam"]);
  assert.equal(q({}, "sync").count, 0);
});

test("paging: true count, 50 per page", () => {
  const rows = Array.from({ length: 120 }, (_, i) => ready(i + 1));
  const p0 = q({ ready: rows }, "ready", 0), p2 = q({ ready: rows }, "ready", 2);
  assert.equal(p0.count, 120); assert.equal(p0.items.length, PAGE_SIZE); assert.equal(p0.hiddenCount, 70);
  assert.equal(p2.items.length, 20); assert.equal(p2.hiddenCount, 0);
});

test("only admin and accounting see queues; tab parsing falls back", () => {
  for (const r of ROLES) assert.equal(canSeeQueues(r), r === "admin" || r === "accounting");
  assert.equal(parseQueueKey("sync"), "sync"); assert.equal(parseQueueKey("nope"), "ready"); assert.equal(parseQueueKey(undefined), "ready");
});

test("loadQueues refuses other roles and attaches next steps", async () => {
  const store = new MemoryQueueStore();
  store.ready = [ready(1)];
  const overview = { getOverviews: async (ids: string[]) => { assert.deepEqual(ids, ["j1"]); return new Map(); } } as never;
  await assert.rejects(loadQueues({ queues: store, overview }, { id: "u", role: "estimator" }), (e: unknown) => e instanceof QueueError && e.code === "forbidden");
  const out = await loadQueues({ queues: store, overview }, { id: "u", role: "accounting" }, 0, NOW);
  assert.equal(out.find((x) => x.key === "ready")!.items.length, 1);
  assert.equal(attachQueueNextSteps(out, { id: "u", role: "admin" }, new Map())[0].items[0].nextStep, undefined);
});

test("follow-up log: rights, stage, note rules", async () => {
  const store = new MemoryQueueStore();
  store.stages.set("a", "depreciation_pending"); store.stages.set("b", "closeout_punchlist");
  const accounting = { id: "u1", role: "accounting" as const };
  await assert.rejects(logFollowUp(store, { id: "u2", role: "estimator" }, "a", "x"), { code: "forbidden" });
  await assert.rejects(logFollowUp(store, accounting, "a", "   "), { code: "note_invalid" });
  await assert.rejects(logFollowUp(store, accounting, "a", "x".repeat(301)), { code: "note_invalid" });
  await assert.rejects(logFollowUp(store, accounting, "a", 5), { code: "note_invalid" });
  await assert.rejects(logFollowUp(store, accounting, "zz", "hi"), { code: "not_found" });
  await assert.rejects(logFollowUp(store, accounting, "b", "hi"), { code: "wrong_stage" });
  await logFollowUp(store, accounting, "a", "  called\n carrier  ");
  assert.equal(store.followUps.length, 1);
  assert.equal(store.followUps[0].note, "called carrier");
});
