// Session 14 step 5b: material list reminders live in the CRM (no email). Rules, who sees what, and every surface's count.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AMBER_AFTER_DAYS, ESCALATE_AFTER_DAYS, badgeCount, daysOpen, homeReminders, jobReminders, materialListHref, reminderLevel,
} from "../src/lib/production/material-reminders.ts";
import { selectNeedsAttention } from "../src/lib/home/selection.ts";
import { loadHome, type HomeDeps } from "../src/lib/home/service.ts";
import { navFor, withMaterialListBadge } from "../src/lib/nav/items.ts";
import { greetingFor } from "../src/lib/roofus/greeting.ts";
import { ROLES, type Role } from "../src/lib/auth/roles.ts";
import type { OpenMaterialList } from "../src/lib/workorders/types.ts";

const NOW = new Date("2026-12-07T18:00:00Z");                // Monday noon Central
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const row = (n: number, d: number, over: Partial<OpenMaterialList> = {}): OpenMaterialList => ({
  jobId: `j${n}`, jobNumber: n, customerName: `Test Customer ${n}`, address: `${n} Test St, Town`, estimatorId: "est",
  signedAt: daysAgo(d), trades: [{ division: "roofing", missing: 2 }], ...over,
});
const u = (role: Role, id = "u1") => ({ id, role });

test("thresholds are 2 days amber and 4 days escalated", () => {
  assert.equal(AMBER_AFTER_DAYS, 2);
  assert.equal(ESCALATE_AFTER_DAYS, 4);
  assert.deepEqual([0, 1, 2, 3, 4, 9].map((d) => reminderLevel(daysAgo(d), NOW)), ["normal", "normal", "amber", "amber", "escalated", "escalated"]);
});

test("days open are company-time (Central) calendar days, not 24-hour blocks", () => {
  // Signed 11:30 PM Central Thursday Dec 3 (05:30Z Dec 4); one hour later, 12:30 AM Central Friday, is 1 day, not 0.
  assert.equal(daysOpen(new Date("2026-12-04T05:30:00Z"), new Date("2026-12-04T06:30:00Z")), 1);
  // Signed 8 AM Central Wednesday; Friday 11 PM Central (05:00Z Saturday) is still Friday: 2 days, amber.
  const signed = new Date("2026-12-02T14:00:00Z");
  assert.equal(daysOpen(signed, new Date("2026-12-05T05:00:00Z")), 2);
  assert.equal(reminderLevel(signed, new Date("2026-12-05T05:00:00Z")), "amber");
  assert.equal(daysOpen(NOW, NOW), 0);
});

test("job page and jobs list: the job's estimator and admin; nobody else", () => {
  const rows = [row(1, 1), row(2, 5, { estimatorId: "other" }), row(3, 3)];
  assert.deepEqual(jobReminders(rows, u("estimator", "est"), NOW).map((r) => r.jobNumber), [3, 1]);      // own only, oldest first
  assert.deepEqual(jobReminders(rows, u("admin"), NOW).map((r) => r.jobNumber), [2, 3, 1]);             // admin sees all, any age
  for (const role of ["production_manager", "csr", "crew_leader", "accounting"] as Role[]) assert.deepEqual(jobReminders(rows, u(role, "est"), NOW), []);
  const r = jobReminders([row(7, 3, { trades: [{ division: "roofing", missing: 2 }, { division: "siding", missing: 3 }] })], u("admin"), NOW)[0];
  assert.equal(r.itemsLeft, 5);
  assert.equal(r.daysOpen, 3);
  assert.equal(r.level, "amber");
  assert.equal(r.href, "/jobs/j7/production#material-list");
  assert.equal(materialListHref("x"), "/jobs/x/production#material-list");
});

test("home: estimator any age; admin and the trade's PM only from day 4; PM counts only their trades", () => {
  const both = { trades: [{ division: "roofing" as const, missing: 2 }, { division: "siding" as const, missing: 1 }] };
  const rows = [row(1, 1), row(2, 3), row(3, 4, both), row(4, 6, { estimatorId: "other", trades: [{ division: "siding", missing: 4 }] })];
  assert.deepEqual(homeReminders(rows, u("estimator", "est"), [], NOW).map((r) => r.jobNumber), [3, 2, 1]);
  assert.deepEqual(homeReminders(rows, u("admin"), [], NOW).map((r) => r.jobNumber), [4, 3]);
  const roofPm = homeReminders(rows, u("production_manager"), ["roofing"], NOW);
  assert.deepEqual(roofPm.map((r) => [r.jobNumber, r.itemsLeft]), [[3, 2]]);                       // job 4 is siding only; job 3 counts roofing only
  const sidingPm = homeReminders(rows, u("production_manager"), ["siding"], NOW);
  assert.deepEqual(sidingPm.map((r) => [r.jobNumber, r.itemsLeft]), [[4, 4], [3, 1]]);
  assert.deepEqual(homeReminders(rows, u("production_manager"), [], NOW), []);
  for (const role of ["csr", "crew_leader", "accounting"] as Role[]) assert.deepEqual(homeReminders(rows, u(role, "est"), ["roofing"], NOW), []);
});

test("nav badge: the estimator's own open count; 0 for everyone else", () => {
  const rows = [row(1, 1), row(2, 5), row(3, 2, { estimatorId: "other" })];
  assert.equal(badgeCount(rows, u("estimator", "est")), 2);
  assert.equal(badgeCount(rows, u("estimator", "nobody")), 0);
  for (const role of ROLES.filter((r) => r !== "estimator")) assert.equal(badgeCount(rows, u(role, "est")), 0);
});

test("nav badge sits on Home for estimators with a count only", () => {
  const home = (n: ReturnType<typeof navFor>) => [...n.tabs, ...n.more].find((i) => i.key === "home");
  const est = withMaterialListBadge(navFor("estimator"), "estimator", 2);
  assert.deepEqual(home(est)?.badge, { count: 2, label: "2 material lists to complete" });
  assert.equal([...est.tabs, ...est.more].filter((i) => i.badge).length, 1);
  assert.equal(home(withMaterialListBadge(navFor("estimator"), "estimator", 0))?.badge, undefined);
  for (const role of ROLES.filter((r) => r !== "estimator")) {
    const n = withMaterialListBadge(navFor(role), role, 3);
    assert.ok([...n.tabs, ...n.more].every((i) => !i.badge), role);
  }
});

test("Roofus: one short line with the count, read aloud; nothing at 0", () => {
  const g = greetingFor({ fullName: "Ann Smith", now: NOW, seenOn: null, voice: true, materialLists: 2 });
  assert.equal(g.note, "You have 2 material lists to complete.");
  assert.ok(g.speech.includes("You have 2 material lists to complete."));
  assert.equal(greetingFor({ fullName: "A", now: NOW, seenOn: null, voice: true, materialLists: 1 }).note, "You have 1 material list to complete.");
  for (const materialLists of [0, undefined]) {
    const none = greetingFor({ fullName: "A", now: NOW, seenOn: null, voice: true, materialLists });
    assert.equal(none.note, null);
    assert.ok(!/material list/i.test(none.speech));
  }
});

test("Needs attention: admin and PM get a 'Material lists overdue' group linking straight to the step", () => {
  const overdue = homeReminders([row(2, 5), row(1, 6)], u("admin"), [], NOW);
  for (const role of ["admin", "production_manager"] as Role[]) {
    const g = selectNeedsAttention({ role, userId: "u1" }, { materialListsOverdue: overdue }, NOW).find((x) => x.key === "materialListsOverdue")!;
    assert.equal(g.title, "Material lists overdue");
    assert.equal(g.count, 2);
    assert.deepEqual(g.items.map((i) => i.jobNumber), [1, 2]);
    assert.equal(g.items[0].href, "/jobs/j1/production#material-list");
  }
  for (const role of ["estimator", "csr", "accounting", "crew_leader"] as Role[]) {
    assert.ok(!selectNeedsAttention({ role, userId: "u1" }, { materialListsOverdue: overdue }, NOW).some((x) => x.key === "materialListsOverdue"));
  }
});

// loadHome wiring: a store whose every query returns nothing, except the open material lists.
function deps(rows: OpenMaterialList[], pmDivs: ("roofing" | "siding")[] = [], fail = false): HomeDeps {
  const none = async () => [];
  const home = new Proxy({}, { get: (_t, k) => (k === "reviewQueueCount" ? async () => 0 : k === "monthlyGoalCents" ? async () => 0 : k === "latestPruettRun" ? async () => null : none) });
  const overview = { getOverview: async () => null, getOverviews: async () => new Map(), pmDivisions: async () => pmDivs } as unknown as HomeDeps["overview"];
  return {
    home: home as HomeDeps["home"], overview, commissionUnpaidCents: async () => 0,
    openMaterialLists: async () => { if (fail) throw new Error("db down"); return rows; },
  };
}

test("loadHome: the estimator's card rows, admin's and PM's escalated group, and a failure never breaks the page", async () => {
  const rows = [row(1, 1), row(2, 4), row(3, 5, { estimatorId: "other", trades: [{ division: "siding", missing: 1 }] })];
  const est = await loadHome(deps(rows), u("estimator", "est"), NOW);
  if (est.kind !== "estimator") return assert.fail("estimator view");
  assert.deepEqual(est.materialLists.map((r) => [r.jobNumber, r.level]), [[2, "escalated"], [1, "normal"]]);
  const admin = await loadHome(deps(rows), u("admin"), NOW);
  if (admin.kind !== "attention") return assert.fail("attention");
  assert.deepEqual(admin.groups.find((g) => g.key === "materialListsOverdue")!.items.map((i) => i.jobNumber), [3, 2]);
  const pm = await loadHome(deps(rows, ["roofing"]), u("production_manager", "pm"), NOW);
  if (pm.kind !== "attention") return assert.fail("attention");
  assert.deepEqual(pm.groups.find((g) => g.key === "materialListsOverdue")!.items.map((i) => i.jobNumber), [2]);
  const down = await loadHome(deps(rows, [], true), u("estimator", "est"), NOW);
  if (down.kind !== "estimator") return assert.fail("estimator view");
  assert.deepEqual(down.materialLists, []);
});
