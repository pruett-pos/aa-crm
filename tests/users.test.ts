import { test } from "node:test";
import assert from "node:assert/strict";
import { ROLES } from "../src/lib/auth/roles.ts";
import type { AuthUser } from "../src/lib/auth/store.ts";
import { MemoryUserAdminStore } from "../src/lib/users/memory-store.ts";
import { UserError, addUser, changeUser, cleanPhone, inviteUser, INVITE_ERROR_TEXT, listUsers, GOAL_MAX_CENTS, GOAL_MIN_CENTS, type UserErrorCode } from "../src/lib/users/service.ts";

function setup() {
  const store = new MemoryUserAdminStore();
  const admin = store.seed({ fullName: "AL Admin", email: "al@x.com", role: "admin" });
  const actor: AuthUser = { id: admin.id, fullName: admin.fullName, email: admin.email, role: "admin", active: true };
  return { store, admin, actor };
}
const code = async (p: Promise<unknown>): Promise<string> => { try { await p; return "ok"; } catch (e) { return e instanceof UserError ? e.code : `other:${e}`; } };
const asRole = (actor: AuthUser, role: AuthUser["role"]): AuthUser => ({ ...actor, role });
const base = { fullName: "Pat Smith", email: "pat@x.com", role: "estimator" };

test("role check: only an active admin can list, add or change users", async () => {
  const { store, actor, admin } = setup();
  for (const role of ROLES) {
    const a = asRole(actor, role);
    const expected = role === "admin" ? "ok" : "forbidden";
    assert.equal(await code(listUsers(store, a)), expected, `list as ${role}`);
    assert.equal(await code(addUser(store, a, { ...base, email: `${role}@x.com` })), expected, `add as ${role}`);
    assert.equal(await code(changeUser(store, a, admin.id, { phone: "417-555-0100" })), expected, `change as ${role}`);
  }
  assert.equal(await code(listUsers(store, { ...actor, active: false })), "forbidden", "a deactivated admin is not an admin");
  assert.deepEqual(store.users.map((u) => u.email).sort(), ["admin@x.com", "al@x.com"], "nothing was created by the non-admins");
  assert.equal(store.audits.filter((a) => a.actorId !== actor.id).length, 0);
});

test("add: details are cleaned, the email is lowercased, and an audit entry names the actor", async () => {
  const { store, actor } = setup();
  const u = await addUser(store, actor, { fullName: "  Pat   Smith ", email: " Pat@X.com ", phone: "417.555.0123", role: "csr", market: "west_plains" });
  assert.deepEqual([u.fullName, u.email, u.phone, u.role, u.market, u.active], ["Pat Smith", "pat@x.com", "(417) 555-0123", "csr", "west_plains", true]);
  assert.equal(store.audits.length, 1);
  assert.equal(store.audits[0].action, "user.created");
  assert.equal(store.audits[0].actorId, actor.id);
  assert.equal(store.audits[0].entityId, u.id);
});

test("add: validation", async () => {
  const { store, actor } = setup();
  const cases: [Record<string, unknown>, UserErrorCode][] = [
    [{ fullName: "A" }, "invalid_name"], [{ email: "nope" }, "invalid_email"], [{ phone: "123" }, "invalid_phone"],
    [{ role: "owner" }, "invalid_role"], [{ market: "mars" }, "invalid_market"], [{ email: "AL@x.com" }, "duplicate_email"],
    [{ role: "production_manager", divisions: ["solar"], market: "west_plains" }, "invalid_division"],
    [{ role: "production_manager", divisions: ["roofing"] }, "market_required"],
  ];
  for (const [over, expected] of cases) assert.equal(await code(addUser(store, actor, { ...base, ...over })), expected, JSON.stringify(over));
  assert.equal(store.users.length, 1);
  assert.equal(store.audits.length, 0, "a refused add leaves no audit entry");
});

test("phone: blank is fine, a leading 1 is dropped, anything else must be 10 digits", () => {
  assert.equal(cleanPhone(""), null);
  assert.equal(cleanPhone(undefined), null);
  assert.equal(cleanPhone("1 (417) 555-0123"), "(417) 555-0123");
  assert.throws(() => cleanPhone("555-0123"), UserError);
});

test("crew leaders can be added like anyone else", async () => {
  const { store, actor } = setup();
  const u = await addUser(store, actor, { fullName: "Crew Three", email: "crew3@x.com", role: "crew_leader", market: "springfield", phone: "4175550199" });
  assert.equal(u.role, "crew_leader");
});

test("production manager: divisions are assigned in their market, and one PM per division per market", async () => {
  const { store, actor } = setup();
  const a = await addUser(store, actor, { fullName: "Pm One", email: "pm1@x.com", role: "production_manager", market: "west_plains", divisions: ["roofing", "siding", "roofing"] });
  assert.deepEqual(a.divisions.sort(), ["roofing", "siding"]);
  assert.equal(await code(addUser(store, actor, { fullName: "Pm Two", email: "pm2@x.com", role: "production_manager", market: "west_plains", divisions: ["siding"] })), "division_taken");
  const ok = await addUser(store, actor, { fullName: "Pm Two", email: "pm2@x.com", role: "production_manager", market: "springfield", divisions: ["siding"] });
  assert.deepEqual(ok.divisions, ["siding"]);
});

test("change role: audited with before and after, ends the person's sessions, drops divisions when leaving PM", async () => {
  const { store, actor } = setup();
  const pm = await addUser(store, actor, { fullName: "Pm One", email: "pm1@x.com", role: "production_manager", market: "west_plains", divisions: ["roofing"] });
  const r = await changeUser(store, actor, pm.id, { role: "estimator" });
  assert.equal(r.role, "estimator");
  assert.deepEqual(r.divisions, []);
  assert.deepEqual(store.managers, [], "lead routing no longer points at them");
  assert.ok(store.revoked.includes(pm.id));
  const kinds = store.audits.map((a) => a.action);
  assert.ok(kinds.includes("user.role_changed") && kinds.includes("user.divisions_changed"));
  assert.deepEqual(store.audits.find((a) => a.action === "user.role_changed")!.details, { from: "production_manager", to: "estimator" });
});

test("deactivate and reactivate: sessions end, divisions are cleared, both are audited", async () => {
  const { store, actor } = setup();
  const pm = await addUser(store, actor, { fullName: "Pm One", email: "pm1@x.com", role: "production_manager", market: "west_plains", divisions: ["gutters"] });
  const off = await changeUser(store, actor, pm.id, { active: false });
  assert.equal(off.active, false);
  assert.deepEqual(off.divisions, []);
  assert.ok(store.revoked.includes(pm.id));
  const on = await changeUser(store, actor, pm.id, { active: true });
  assert.equal(on.active, true);
  assert.deepEqual(store.audits.map((a) => a.action).filter((a) => a !== "user.created"), ["user.deactivated", "user.divisions_changed", "user.reactivated"]);
});

test("an admin cannot change their own role, deactivate themselves, or change their own email", async () => {
  const { store, actor, admin } = setup();
  assert.equal(await code(changeUser(store, actor, admin.id, { role: "csr" })), "cannot_change_own_role");
  assert.equal(await code(changeUser(store, actor, admin.id, { active: false })), "cannot_deactivate_self");
  assert.equal(await code(changeUser(store, actor, admin.id, { email: "new@x.com" })), "cannot_change_own_email");
  assert.equal(store.users[0].role, "admin");
  assert.equal(store.audits.length, 0);
  // but name and phone are fine, and re-sending the same role is not a change
  const r = await changeUser(store, actor, admin.id, { fullName: "Al K", role: "admin", phone: "417-555-0100" });
  assert.deepEqual([r.fullName, r.phone, r.role], ["Al K", "(417) 555-0100", "admin"]);
});

test("another admin can be demoted or turned off, because the acting admin remains", async () => {
  const { store, actor } = setup();
  const b = store.seed({ fullName: "Second Admin", email: "b@x.com", role: "admin" });
  assert.equal((await changeUser(store, actor, b.id, { active: false })).active, false);
});

test("a change that changes nothing writes nothing", async () => {
  const { store, actor } = setup();
  const u = await addUser(store, actor, base);
  const n = store.audits.length;
  await changeUser(store, actor, u.id, { fullName: u.fullName, role: u.role, email: u.email });
  assert.equal(store.audits.length, n);
});

test("change: email must stay unique, unknown users are not found, non-PMs cannot take divisions", async () => {
  const { store, actor } = setup();
  const u = await addUser(store, actor, base);
  assert.equal(await code(changeUser(store, actor, u.id, { email: "AL@x.com" })), "duplicate_email");
  assert.equal(await code(changeUser(store, actor, "nope", { phone: "" })), "not_found");
  assert.equal(await code(changeUser(store, actor, u.id, { divisions: ["roofing"] })), "not_a_manager");
});

test("moving a PM to another market moves their divisions with them, and checks that market is free", async () => {
  const { store, actor } = setup();
  const a = await addUser(store, actor, { fullName: "Pm One", email: "pm1@x.com", role: "production_manager", market: "west_plains", divisions: ["roofing"] });
  await addUser(store, actor, { fullName: "Pm Two", email: "pm2@x.com", role: "production_manager", market: "springfield", divisions: ["roofing"] });
  assert.equal(await code(changeUser(store, actor, a.id, { market: "springfield" })), "division_taken");
  const r = await changeUser(store, actor, a.id, { market: "nw_arkansas" });
  assert.deepEqual(store.managers.filter((m) => m.userId === a.id), [{ division: "roofing", market: "nw_arkansas", userId: a.id }]);
  assert.equal(r.market, "nw_arkansas");
});

// ---------- truck setting (estimator commission: company truck 8% base, own truck 10% base) ----------
const estimator = async (store: MemoryUserAdminStore, actor: AuthUser, over: Record<string, unknown> = {}) =>
  addUser(store, actor, { fullName: "Est One", email: `est${store.users.length}@x.com`, role: "estimator", ...over });

test("truck: an admin can switch an estimator to own truck and back; each change is audited with who, old and new", async () => {
  const { store, actor } = setup();
  const e = await estimator(store, actor);
  assert.equal(e.ownTruck, false, "company truck is the default");
  const on = await changeUser(store, actor, e.id, { ownTruck: true });
  assert.equal(on.ownTruck, true);
  const off = await changeUser(store, actor, e.id, { ownTruck: false });
  assert.equal(off.ownTruck, false);
  const rows = store.audits.filter((a) => a.action === "user.truck_changed");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.details), [{ from: false, to: true }, { from: true, to: false }]);
  assert.ok(rows.every((r) => r.actorId === actor.id && r.entityId === e.id && r.at instanceof Date));
  assert.match(rows[0].summary, /company truck \(8% base\) to own truck \(10% base\)/);
});

test("truck: only an admin can change it; the setting is unchanged and nothing is audited", async () => {
  const { store, actor } = setup();
  const e = await estimator(store, actor);
  const before = store.audits.length;
  for (const role of ROLES.filter((r) => r !== "admin")) {
    assert.equal(await code(changeUser(store, asRole(actor, role), e.id, { ownTruck: true })), "forbidden", role);
  }
  assert.equal(store.users.find((u) => u.id === e.id)!.ownTruck, false);
  assert.equal(store.audits.length, before);
});

test("truck: setting the same value changes nothing and writes no audit row", async () => {
  const { store, actor } = setup();
  const e = await estimator(store, actor, { ownTruck: true });
  const n = store.audits.length;
  await changeUser(store, actor, e.id, { ownTruck: true });
  assert.equal(store.audits.length, n);
});

test("truck: only estimators have it; leaving the estimator role clears it (audited)", async () => {
  const { store, actor } = setup();
  const csr = await addUser(store, actor, { fullName: "Csr One", email: "csr@x.com", role: "csr" });
  assert.equal(await code(changeUser(store, actor, csr.id, { ownTruck: true })), "not_an_estimator");
  assert.equal(await code(addUser(store, actor, { fullName: "Csr Two", email: "csr2@x.com", role: "csr", ownTruck: true })), "not_an_estimator");
  const e = await estimator(store, actor, { ownTruck: true });
  assert.equal(e.ownTruck, true);
  const moved = await changeUser(store, actor, e.id, { role: "csr" });
  assert.equal(moved.ownTruck, false);
  assert.ok(store.audits.some((a) => a.action === "user.truck_changed" && (a.details as { to: boolean }).to === false));
});

// ---------- monthly sales goal (estimators only, admin-set, shown on the estimator's home screen) ----------

test("goal: an admin sets and clears an estimator's goal; each change is audited with old and new", async () => {
  const { store, actor } = setup();
  const e = await addUser(store, actor, { ...base });
  assert.equal(e.monthlyGoalCents, null, "no goal by default");
  const set = await changeUser(store, actor, e.id, { monthlyGoalCents: 5_000_000 });
  assert.equal(set.monthlyGoalCents, 5_000_000);
  await changeUser(store, actor, e.id, { monthlyGoalCents: null });
  const rows = store.audits.filter((a) => a.action === "user.goal_changed");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].details, { from: null, to: 5_000_000 });
  assert.deepEqual(rows[1].details, { from: 5_000_000, to: null });
  assert.equal(rows[0].actorId, actor.id);
  assert.match(rows[0].summary, /no goal to \$50,000 a month/);
});

test("goal: only an admin can change it; nothing changes and nothing is audited", async () => {
  const { store, actor } = setup();
  const e = await addUser(store, actor, { ...base });
  for (const role of ROLES.filter((r) => r !== "admin")) {
    assert.equal(await code(changeUser(store, asRole(actor, role), e.id, { monthlyGoalCents: 5_000_000 })), "forbidden", role);
  }
  assert.equal((await store.get(e.id))!.monthlyGoalCents, null);
  assert.equal(store.audits.filter((a) => a.action === "user.goal_changed").length, 0);
});

test("goal: must be a sensible whole number of cents", async () => {
  const { store, actor } = setup();
  const e = await addUser(store, actor, { ...base });
  for (const bad of [0, -100, GOAL_MIN_CENTS - 1, GOAL_MAX_CENTS + 1, 1234.5, Number.NaN]) {
    assert.equal(await code(changeUser(store, actor, e.id, { monthlyGoalCents: bad })), "invalid_goal", String(bad));
  }
  assert.equal(await code(changeUser(store, actor, e.id, { monthlyGoalCents: GOAL_MIN_CENTS })), "ok");
  assert.equal(await code(changeUser(store, actor, e.id, { monthlyGoalCents: GOAL_MAX_CENTS })), "ok");
});

test("goal: only estimators have one; setting the same value writes no audit row; leaving the role clears it", async () => {
  const { store, actor } = setup();
  const csr = await addUser(store, actor, { ...base, email: "c@x.com", role: "csr" });
  assert.equal(await code(changeUser(store, actor, csr.id, { monthlyGoalCents: 5_000_000 })), "not_an_estimator");
  assert.equal(await code(changeUser(store, actor, csr.id, { monthlyGoalCents: null })), "ok", "clearing is always allowed");

  const e = await addUser(store, actor, { ...base });
  await changeUser(store, actor, e.id, { monthlyGoalCents: 5_000_000 });
  await changeUser(store, actor, e.id, { monthlyGoalCents: 5_000_000 });
  assert.equal(store.audits.filter((a) => a.action === "user.goal_changed").length, 1);

  const moved = await changeUser(store, actor, e.id, { role: "csr" });
  assert.equal(moved.monthlyGoalCents, null);
  const last = store.audits.filter((a) => a.action === "user.goal_changed").at(-1)!;
  assert.deepEqual(last.details, { from: 5_000_000, to: null });
});

// ---- invite email ----
import { inviteEmailText } from "../src/integrations/resend/index.ts";
const NOW = new Date("2026-12-04T15:00:00Z");
const sender = (fail = false) => {
  const sent: { to: string; name: string; loginUrl: string }[] = [];
  return { sent, deps: { loginUrl: "https://crm.aaqualityroofing.com/login", now: () => NOW, send: async (a: { to: string; name: string; loginUrl: string }) => { if (fail) throw new Error("Resend failed: domain not verified (secret detail)"); sent.push(a); } } };
};

test("inviting emails the login link, records the time and audits it", async () => {
  const { store, actor } = setup();
  const pat = await addUser(store, actor, base);
  const s = sender();
  const r = await inviteUser(store, actor, pat.id, s.deps);
  assert.equal(r.sent, true);
  assert.deepEqual(s.sent, [{ to: "pat@x.com", name: "Pat Smith", loginUrl: "https://crm.aaqualityroofing.com/login" }]);
  assert.equal(r.user.inviteSentAt?.toISOString(), NOW.toISOString());
  assert.equal(r.user.inviteError, null);
  assert.equal(store.audits.at(-1)!.action, "user.invite_sent");
  assert.equal(store.audits.at(-1)!.actorId, actor.id);
});

test("a failed email never loses the user: a fixed error is saved (not the provider's text) and audited", async () => {
  const { store, actor } = setup();
  const pat = await addUser(store, actor, base);
  const r = await inviteUser(store, actor, pat.id, sender(true).deps);
  assert.equal(r.sent, false);
  assert.equal(r.user.inviteError, INVITE_ERROR_TEXT);
  assert.ok(!JSON.stringify(store.audits).includes("secret detail") && !JSON.stringify(r.user).includes("secret detail"));
  assert.equal(r.user.inviteSentAt, null);
  assert.equal(store.audits.at(-1)!.action, "user.invite_failed");
  assert.ok(store.users.some((u) => u.email === "pat@x.com"), "the user still exists");
});

test("resending after a failure clears the error", async () => {
  const { store, actor } = setup();
  const pat = await addUser(store, actor, base);
  await inviteUser(store, actor, pat.id, sender(true).deps);
  const r = await inviteUser(store, actor, pat.id, sender().deps);
  assert.equal(r.user.inviteError, null);
  assert.ok(r.user.inviteSentAt);
});

test("only an active admin can invite; the person must exist and be active", async () => {
  const { store, actor } = setup();
  const pat = await addUser(store, actor, base);
  for (const role of ROLES) {
    const s = sender();
    assert.equal(await code(inviteUser(store, asRole(actor, role), pat.id, s.deps)), role === "admin" ? "ok" : "forbidden", role);
    if (role !== "admin") assert.equal(s.sent.length, 0, `no email for ${role}`);
  }
  assert.equal(await code(inviteUser(store, actor, "nobody", sender().deps)), "not_found");
  await changeUser(store, actor, pat.id, { active: false });
  const s = sender();
  assert.equal(await code(inviteUser(store, actor, pat.id, s.deps)), "user_inactive");
  assert.equal(s.sent.length, 0);
});

test("the welcome email names the login page and both ways in, and carries no token", () => {
  const t = inviteEmailText("Pat Smith", "https://crm.aaqualityroofing.com/login");
  assert.ok(t.includes("https://crm.aaqualityroofing.com/login"));
  assert.ok(t.includes("Sign in with Google") && t.includes("Email me a sign-in link"));
  assert.ok(!t.includes("token") && !t.includes("confirm?"));
});
