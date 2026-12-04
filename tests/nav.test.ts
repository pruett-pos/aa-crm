import { test } from "node:test";
import assert from "node:assert/strict";
import { navFor, activeKey, MAX_TABS } from "../src/lib/nav/items.ts";
import { ROLES } from "../src/lib/auth/roles.ts";

test("every role gets at most 5 bottom tabs, counting the More slot", () => {
  for (const role of ROLES) {
    const { tabs, more } = navFor(role);
    const slots = tabs.length + (more.length > 0 ? 1 : 0);
    assert.ok(slots >= 1 && slots <= MAX_TABS, `${role} has ${slots} slots`);
    assert.equal(tabs[0].key, "home", `${role}: Home first`);
  }
});

test("no item appears twice and every href is a known screen", () => {
  for (const role of ROLES) {
    const { tabs, more } = navFor(role);
    const all = [...tabs, ...more];
    assert.equal(new Set(all.map((i) => i.key)).size, all.length);
    assert.equal(new Set(all.map((i) => i.href)).size, all.length);
    for (const i of all) assert.ok(i.href.startsWith("/") && i.label.length > 0);
  }
});

test("menus follow the existing role checks", () => {
  const keys = (r: (typeof ROLES)[number]) => { const n = navFor(r); return [...n.tabs, ...n.more].map((i) => i.key); };
  assert.ok(keys("admin").includes("settings") && keys("admin").includes("payouts"));
  for (const r of ["csr", "estimator", "production_manager", "crew_leader", "accounting"] as const) {
    assert.ok(!keys(r).includes("settings"), `${r} has no admin Settings item`);
  }
  assert.deepEqual(keys("crew_leader"), ["home", "schedule", "mySettings"]);
  assert.ok(keys("csr").includes("newLead") && !keys("csr").includes("jobs") && !keys("csr").includes("commissions"));
  assert.ok(keys("estimator").includes("commissions") && !keys("estimator").includes("payouts"));
  assert.ok(keys("accounting").includes("payouts") && !keys("accounting").includes("schedule"));
  assert.ok(!keys("production_manager").includes("commissions"));
  assert.ok(!keys("crew_leader").includes("reports"));
  const SEPARATE = ["users", "commissionSettings", "marketing", "products", "assemblies", "aerial", "hover", "audit"];
  for (const r of ROLES) for (const k of SEPARATE) assert.ok(!keys(r).includes(k), `${r}: "${k}" lives on the Settings page, not in the menu`);
  assert.ok(!keys("admin").includes("mySettings"), "admins reach My settings from the Settings page");
  for (const r of ["csr", "estimator", "production_manager", "crew_leader", "accounting"] as const) assert.ok(keys(r).includes("mySettings"), `${r} keeps My settings`);
});

test("activeKey picks the most specific item", () => {
  const items = navFor("admin");
  const all = [...items.tabs, ...items.more];
  assert.equal(activeKey(all, "/"), "home");
  assert.equal(activeKey(all, "/jobs/abc/scope"), "jobs");
  assert.equal(activeKey(all, "/leads/new"), "newLead");
  assert.equal(activeKey(all, "/leads"), "leads");
  assert.equal(activeKey(all, "/commissions/payouts"), "payouts");
  assert.equal(activeKey(all, "/unknown"), null);
});

test("every /settings page highlights the single Settings item for admins", () => {
  const n = navFor("admin");
  const all = [...n.tabs, ...n.more];
  for (const p of ["/settings", "/settings/users", "/settings/aerial", "/settings/hover", "/settings/audit", "/settings/products/anything", "/settings/me"]) {
    assert.equal(activeKey(all, p), "settings", p);
  }
});
test("non-admins highlight My settings on /settings/me", () => {
  const n = navFor("estimator");
  assert.equal(activeKey([...n.tabs, ...n.more], "/settings/me"), "mySettings");
});
