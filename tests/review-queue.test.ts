// Session 15: receipts waiting for review, as reminders in the CRM only (no email). Who sees which, the 3-day amber,
// the admin's home, the nav badge and the office Receipts queue.
import { test } from "node:test";
import assert from "node:assert/strict";
import { OVERDUE_AFTER_DAYS, canSeeReviewQueue, homeReceipts, receiptBadgeCount, toReminder, visibleReceipts } from "../src/lib/costs/review-reminders.ts";
import { selectNeedsAttention } from "../src/lib/home/selection.ts";
import { selectQueues, QUEUE_KEYS } from "../src/lib/queues/selection.ts";
import { navFor, withReceiptBadge } from "../src/lib/nav/items.ts";
import { ROLES, type Role } from "../src/lib/auth/roles.ts";
import type { ReviewSummary } from "../src/lib/costs/types.ts";
import type { Division } from "../src/lib/rules.ts";

const NOW = new Date("2026-12-07T18:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const r = (id: string, division: Division | null, age: number): ReviewSummary => ({
  id, supplierName: "Fake Supply", invoiceNumber: `INV-${id}`, totalCents: 10950, suggestedDivision: division, createdAt: daysAgo(age),
});
const rows = [r("roof", "roofing", 1), r("side", "siding", 0), r("unknown", null, 4)];
const u = (role: Role) => ({ role });

test("who reviews which: admin and accounting all; a PM their trades plus unknown; nobody else", () => {
  assert.deepEqual(visibleReceipts(rows, u("admin"), []).map((x) => x.id), ["unknown", "roof", "side"], "oldest first");
  assert.equal(visibleReceipts(rows, u("accounting"), []).length, 3);
  assert.deepEqual(visibleReceipts(rows, u("production_manager"), ["roofing"]).map((x) => x.id), ["unknown", "roof"]);
  assert.deepEqual(visibleReceipts(rows, u("production_manager"), ["siding", "gutters"]).map((x) => x.id), ["unknown", "side"]);
  for (const role of ["estimator", "crew_leader", "csr"] as Role[]) {
    assert.deepEqual(visibleReceipts(rows, u(role), ["roofing"]), [], role);
    assert.equal(canSeeReviewQueue(role), false);
  }
});

test("after 3 days a receipt is amber and also shows on the admin's home", () => {
  assert.equal(OVERDUE_AFTER_DAYS, 3);
  assert.equal(toReminder(r("a", null, 2), NOW).overdue, false);
  assert.equal(toReminder(r("a", null, 3), NOW).overdue, true);
  assert.deepEqual(homeReceipts(rows, u("admin"), [], NOW).map((x) => x.id), ["unknown"]);
  assert.deepEqual(homeReceipts(rows, u("production_manager"), ["roofing"], NOW).map((x) => [x.id, x.overdue]), [["unknown", true], ["roof", false]]);
  assert.deepEqual(homeReceipts(rows, u("accounting"), [], NOW), [], "accounting sees them in the office queues instead");
  assert.equal(toReminder(rows[0], NOW).href, "/receipts#receipt-roof");
});

test("home groups: PM 'Receipts to review', admin 'Receipts waiting over 3 days', amber items", () => {
  const pmGroup = selectNeedsAttention({ role: "production_manager", userId: "pm" }, { receiptsToReview: homeReceipts(rows, u("production_manager"), ["roofing"], NOW) }, NOW).find((g) => g.key === "receiptsToReview")!;
  assert.equal(pmGroup.count, 2);
  assert.deepEqual(pmGroup.items.map((i) => i.flagged), [true, false]);
  assert.equal(pmGroup.items[0].href, "/receipts#receipt-unknown");
  assert.match(pmGroup.items[0].note, /Fake Supply \$109\.50, waiting 4 days/);
  const adminGroups = selectNeedsAttention({ role: "admin", userId: "a" }, { receiptsOverdue: homeReceipts(rows, u("admin"), [], NOW) }, NOW);
  assert.equal(adminGroups.find((g) => g.key === "receiptsOverdue")!.count, 1);
  assert.ok(!adminGroups.some((g) => g.key === "receiptsToReview"));
});

test("nav: a Receipts item for admin, accounting and PMs, with the count of receipts they may review", () => {
  for (const role of ROLES) {
    const has = [...navFor(role).tabs, ...navFor(role).more].some((i) => i.key === "receipts");
    assert.equal(has, ["admin", "accounting", "production_manager"].includes(role), role);
  }
  const nav = withReceiptBadge(navFor("production_manager"), "production_manager", receiptBadgeCount(rows, u("production_manager"), ["roofing"]));
  const item = [...nav.tabs, ...nav.more].find((i) => i.key === "receipts")!;
  assert.deepEqual(item.badge, { count: 2, label: "2 receipts to review" });
  const none = withReceiptBadge(navFor("admin"), "admin", 0);
  assert.equal([...none.tabs, ...none.more].find((i) => i.key === "receipts")!.badge, undefined, "nothing at zero");
  const est = withReceiptBadge(navFor("estimator"), "estimator", 5);
  assert.ok(![...est.tabs, ...est.more].some((i) => i.badge), "estimators never get it");
});

test("office queues: a Receipts tab with bills that need accounting first, then receipts oldest first", () => {
  assert.ok((QUEUE_KEYS as readonly string[]).includes("receipts"));
  const empty = { ready: [], owed: [], depreciation: [], companycam: [], hover: [], pruett: null, quickbooks: [] };
  const q = selectQueues({
    ...empty,
    receipts: rows.map((x) => toReminder(x, NOW)),
    bills: [{ receiptId: "b1", status: "void_needed", supplierName: "Fake Supply", invoiceNumber: "INV-9", attempts: 2, lastError: "QuickBooks said no", jobId: "j1" }],
  }, NOW).find((x) => x.key === "receipts")!;
  assert.equal(q.count, 4);
  assert.equal(q.items[0].title, "Void the QuickBooks bill for Fake Supply INV-9");
  assert.match(q.items[0].note, /QuickBooks said no/);
  assert.equal(q.items[0].href, "/jobs/j1/costs");
  assert.deepEqual(q.items.slice(1).map((i) => [i.key, i.flagged]), [["receipt:unknown", true], ["receipt:roof", false], ["receipt:side", false]]);
  assert.equal(selectQueues(empty, NOW).find((x) => x.key === "receipts")!.count, 0, "nothing passed, nothing shown");
});
