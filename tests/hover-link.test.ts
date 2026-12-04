import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { HoverError, createHoverClient, CAPTURE_ONLY_DELIVERABLE_ID, type FetchLike, type HoverJob, type HoverUser } from "../src/integrations/hover/client.ts";
import { ensureHoverJob, type HoverLinkClient } from "../src/lib/hover/link.ts";
import { MemoryHoverLinkStore } from "../src/lib/hover/link-memory-store.ts";
import { shouldPrepareHoverJob } from "../src/lib/hover/trigger.ts";
import { MAX_ATTEMPTS } from "../src/lib/companycam/logic.ts";
import { companyCamLinks, hoverFallback, hoverLinks, isPhoneOrTablet, HOVER_NEW_JOB_URL } from "../src/lib/links/open.ts";
import { extractHoverMessage, redactHoverMessage, hoverErrorDetail } from "../src/integrations/hover/errors.ts";
import { describeFailure } from "../src/lib/hover/link.ts";
import { cachedDirectory, checkHoverAssignment, chooseAssignee, findHoverUser } from "../src/lib/hover/assignee.ts";

type CreateArg = Parameters<HoverLinkClient["createJob"]>[0];
const hj = (id: string, over: Partial<HoverJob> = {}): HoverJob => ({
  id, webUrl: null, name: null, state: "draft", externalId: null, address: { street: null, city: null, state: null, postalCode: null }, models: [], ...over,
});
const hu = (id: string, email: string, over: Partial<HoverUser> = {}): HoverUser => ({ id, email, firstName: "First" + id, lastName: "Last" + id, state: "activated", admin: false, ...over });
const ORG_USERS = [hu("901", "Est1@Example.com"), hu("900", "al@aaqualityroofing.com", { admin: true, firstName: "Al", lastName: "Boss" })];
function fakeClient(over: { existing?: HoverJob[]; failFirstWith?: HoverError; failAlways?: HoverError; users?: HoverUser[]; usersError?: HoverError } = {}) {
  const created: CreateArg[] = [];
  let n = 0;
  const client: HoverLinkClient = {
    async listJobs() { return over.existing ?? []; },
    async listUsers() { if (over.usersError) throw over.usersError; return over.users ?? ORG_USERS; },
    async createJob(a) {
      created.push(a);
      if (over.failAlways) throw over.failAlways;
      if (over.failFirstWith && created.length === 1) throw over.failFirstWith;
      await new Promise((r) => setTimeout(r, 5));
      return hj(`H${++n}`, { webUrl: `https://hover.to/3d/H${n}` });
    },
  };
  return { client, created };
}
const T0 = new Date("2026-12-01T15:00:00Z");

test("creates a Hover job from the customer, assigned to the estimator's Hover user", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add();
  const { client, created } = fakeClient();
  const r = await ensureHoverJob({ store, client, now: () => T0 }, job.id);
  assert.deepEqual(r, { status: "linked", method: "created", hoverJobId: "H1" });
  assert.deepEqual(created[0].assignTo, { userId: "901" });
  assert.deepEqual(created[0].customer, { name: "Dana Miller", email: "dana@example.com", phone: "417-555-0100" });
  assert.equal(created[0].externalId, "AA-1");
  assert.equal(store.jobs[0].status, "linked");
  assert.equal(store.jobs[0].webUrl, "https://hover.to/3d/H1");
  assert.equal((await ensureHoverJob({ store, client }, job.id)).status, "already_linked");
});

test("the job is assigned to the estimator's Hover user id (email matched case-insensitively), and no note is kept", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add();
  const { client, created } = fakeClient();
  const r = await ensureHoverJob({ store, client, connectingEmail: async () => "al@aaqualityroofing.com", now: () => T0 }, job.id);
  assert.deepEqual(r, { status: "linked", method: "created", hoverJobId: "H1" });
  assert.deepEqual(created.map((c) => c.assignTo), [{ userId: "901" }]);
  assert.equal(store.jobs[0].assignedTo, null);
});

test("links an existing Hover job at the same address instead of creating a duplicate", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add();
  const { client, created } = fakeClient({ existing: [hj("X9", { address: { street: "100 Example Road", city: "West Plains", state: "MO", postalCode: "65775" } })] });
  const r = await ensureHoverJob({ store, client, now: () => T0 }, job.id);
  assert.deepEqual(r, { status: "linked", method: "auto_match", hoverJobId: "X9" });
  assert.equal(created.length, 0);
});

test("two calls at once make one Hover job", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add();
  const { client, created } = fakeClient();
  const [a, b] = await Promise.all([ensureHoverJob({ store, client, now: () => T0 }, job.id), ensureHoverJob({ store, client, now: () => T0 }, job.id)]);
  assert.equal(created.length, 1);
  assert.deepEqual([a.status, b.status].sort(), ["linked", "skipped"]);
});

test("a failure never throws, stores fixed text with a backoff, and gives up after the attempt cap", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add();
  const { client } = fakeClient({ failAlways: new HoverError("server", "secret body Dana Miller 417-555-0100") });
  const r = await ensureHoverJob({ store, client, now: () => T0 }, job.id);
  assert.equal(r.status, "error");
  assert.equal(store.jobs[0].status, "error");
  assert.equal(store.jobs[0].error, "Hover had a problem");
  assert.ok(store.jobs[0].nextAttemptAt! > T0);
  // Within the backoff window nothing is sent, unless the estimator forces a retry.
  assert.deepEqual(await ensureHoverJob({ store, client, now: () => T0 }, job.id), { status: "skipped", reason: "busy" });
  assert.equal((await ensureHoverJob({ store, client, now: () => T0 }, job.id, { force: true })).status, "error");
  store.jobs[0].attempts = MAX_ATTEMPTS; store.jobs[0].nextAttemptAt = null;
  assert.deepEqual(await ensureHoverJob({ store, client, now: () => new Date(T0.getTime() + 1e9) }, job.id), { status: "skipped", reason: "gave_up" });
});

test("no client, or a store that throws, never throws", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add();
  assert.deepEqual(await ensureHoverJob({ store, client: null }, job.id), { status: "not_configured" });
  store.getJob = async () => { throw new Error("db down"); };
  assert.equal((await ensureHoverJob({ store, client: fakeClient().client }, job.id)).status, "error");
});

test("booking trigger: only an appointment that includes roofing", () => {
  const when = new Date("2026-12-05T15:00:00Z");
  assert.equal(shouldPrepareHoverJob({ appointmentAt: when, divisions: ["roofing", "siding"] }), true);
  assert.equal(shouldPrepareHoverJob({ appointmentAt: when, divisions: ["siding"] }), false);
  assert.equal(shouldPrepareHoverJob({ appointmentAt: null, divisions: ["roofing"] }), false);
});

test("the sync list only holds roofing jobs that still need a Hover job", async () => {
  const store = new MemoryHoverLinkStore();
  store.add(); store.add({ divisions: ["siding"] }); store.add({ status: "linked", hoverJobId: "Z" });
  assert.deepEqual((await store.listNeedingSync(10, T0, MAX_ATTEMPTS)).map((j) => j.jobNumber), [1]);
});

// ---------- the real client, with a fake fetch ----------
test("createJob: multipart fields, Capture Only deliverable, no homeowner email, endpoint-only log, 401 refresh", async () => {
  const logs: unknown[] = []; const bodies: FormData[] = []; let calls = 0; const tokens: boolean[] = [];
  const f: FetchLike = async (_u, init) => {
    calls++;
    if (calls === 1) return new Response("{}", { status: 401 });
    bodies.push(init!.body as FormData);
    return new Response(JSON.stringify({ job: { id: 555, state: "draft", location_line_1: "100 Example Rd", machete_blob: { OptInFeature: { designProUrl: "https://hover.to/3d/555" } } } }), { status: 200 });
  };
  const c = createHoverClient({ getAccessToken: async (force) => { tokens.push(force); return "tok-secret"; }, fetch: f, log: async (e) => { logs.push(e); } });
  const job = await c.createJob({
    name: "Miller roof", assignTo: { email: "est1@example.com" }, externalId: "AA-1",
    customer: { name: "Dana Miller", email: "dana@example.com", phone: "417-555-0100" },
    address: { street: "100 Example Rd", city: "West Plains", state: "MO", postalCode: "65775" },
  });
  assert.equal(job.id, "555"); assert.equal(job.webUrl, "https://hover.to/3d/555");
  assert.deepEqual(tokens, [false, true]);
  const form = bodies[0];
  assert.equal(form.get("job[deliverable_id]"), String(CAPTURE_ONLY_DELIVERABLE_ID));
  assert.equal(CAPTURE_ONLY_DELIVERABLE_ID, 7);
  assert.equal(form.get("job[suppress_email]"), "true");
  assert.equal(form.get("current_user_email"), "est1@example.com");
  assert.equal(form.get("job[customer_phone]"), "417-555-0100");
  const logText = JSON.stringify(logs);
  for (const secret of ["Dana", "Miller", "dana@example.com", "417-555", "Example Rd", "tok-secret", "est1@"]) assert.ok(!logText.includes(secret), secret);
  assert.ok(logText.includes("POST /api/v1/jobs"));
});

test("createJob: errors map to kinds", async () => {
  const mk = (status: number) => createHoverClient({ getAccessToken: async () => "t", fetch: async () => new Response("{}", { status }) });
  const args = { name: "n", assignTo: { userId: "1" }, externalId: "x", customer: { name: "a", email: null, phone: null }, address: { street: "s", city: "c", state: "MO", postalCode: "65775" } };
  await assert.rejects(mk(422).createJob(args), (e: HoverError) => e.kind === "bad_request");
  await assert.rejects(mk(500).createJob(args), (e: HoverError) => e.kind === "server");
});

test("the CRM never orders or upgrades a paid Hover deliverable", () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    if (statSync(p).isDirectory()) return n === "generated" ? [] : walk(p);
    return /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
  for (const file of walk("src")) {
    const text = readFileSync(file, "utf8");
    assert.ok(!/deliverable_change_requests/.test(text), `${file} must not call deliverable_change_requests`);
    for (const m of text.matchAll(/deliverable_id\]?["']?\s*[:=,]\s*([^,}\n]+)/g)) assert.ok(/CAPTURE_ONLY_DELIVERABLE_ID/.test(m[1]), `${file}: deliverable must be the Capture Only constant`);
  }
});

// ---------- open links ----------
test("open links: vendor deep links and web fallbacks", () => {
  assert.deepEqual(hoverLinks("555", null), { appUrl: "hihover://aaexteriorgroup/details/identifier/555", webUrl: "https://hover.to/3d/555" });
  assert.equal(hoverLinks("555", "https://hover.to/3d/555?x=1")!.webUrl, "https://hover.to/3d/555?x=1");
  assert.equal(hoverLinks("555", "javascript:alert(1)")!.webUrl, "https://hover.to/3d/555");
  assert.equal(hoverLinks("../x", null), null);
  assert.deepEqual(companyCamLinks("abc123", "https://app.companycam.com/projects/abc123"), { appUrl: "ccam://projects/abc123", webUrl: "https://app.companycam.com/projects/abc123" });
  assert.equal(companyCamLinks("a/b", null), null);
});

test("phone or tablet detection", () => {
  assert.equal(isPhoneOrTablet("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"), true);
  assert.equal(isPhoneOrTablet("Mozilla/5.0 (Linux; Android 14; Pixel 8)"), true);
  assert.equal(isPhoneOrTablet("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5), true);
  assert.equal(isPhoneOrTablet("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0), false);
  assert.equal(isPhoneOrTablet("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), false);
});

// ---------- Hover refuses to create a job: diagnosis and fallbacks ----------
const CREATE_ARGS = { name: "Miller roof", assignTo: { email: "est1@example.com" }, externalId: "AA-1", customer: { name: "Dana Miller", email: "dana@example.com", phone: "417-555-0100" }, address: { street: "100 Example Rd", city: "West Plains", state: "MO", postalCode: "65775" } };

test("error text: JSON bodies are read, client data and tokens are removed, long text is cut", () => {
  assert.equal(extractHoverMessage(JSON.stringify({ error: "Forbidden", message: "Not allowed to create jobs" })), "Forbidden; Not allowed to create jobs");
  assert.equal(extractHoverMessage(JSON.stringify({ errors: { current_user_email: ["is not a user"] } })), "current_user_email is not a user");
  assert.equal(extractHoverMessage("<html><body><h1>Nope</h1></body></html>"), "Nope");
  const red = redactHoverMessage("User dana@example.com / Dana Miller at 100 Example Rd, phone 417-555-0100, Bearer abc.def.ghi, id ABCDEFGHIJKLMNOPQRSTUVWXYZ0123", ["Dana Miller", "100 Example Rd"]);
  for (const bad of ["dana@", "Dana", "Example Rd", "417-555", "abc.def", "ABCDEFGHIJ"]) assert.ok(!red.includes(bad), bad);
  assert.equal(hoverErrorDetail("x".repeat(1000).replace(/x{5}/g, "word ")).length <= 300, true);
  assert.equal(extractHoverMessage(""), "");
});

test("a refused createJob keeps Hover's exact status and message in the call record, without client data", async () => {
  const logs: { status: string; payload?: unknown; error?: string }[] = [];
  const body = JSON.stringify({ error: "forbidden", message: "Your organization cannot create jobs through the API. Contact dana@example.com about 100 Example Rd" });
  const c = createHoverClient({ getAccessToken: async () => "tok-secret-value-1234567890123", fetch: async () => new Response(body, { status: 403 }), log: async (e) => { logs.push(e); } });
  await assert.rejects(c.createJob(CREATE_ARGS), (e: HoverError) => {
    assert.equal(e.kind, "auth");
    assert.equal(e.httpStatus, 403);
    assert.match(e.detail ?? "", /cannot create jobs through the API/);
    return true;
  });
  const entry = logs.find((l) => l.status === "error")!;
  assert.deepEqual((entry.payload as { endpoint: string; httpStatus: number }).httpStatus, 403);
  const text = JSON.stringify(logs);
  assert.match(text, /cannot create jobs through the API/);
  for (const bad of ["dana@example.com", "Example Rd", "tok-secret", "Dana", "est1@"]) assert.ok(!text.includes(bad), bad);
});

test("a refused create is stored on the job with status and message, ready for the sync-errors queue", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add();
  const err = new HoverError("auth", "Hover returned HTTP 403", null, { httpStatus: 403, detail: "Your organization cannot create jobs" });
  const { client } = fakeClient({ failAlways: err });
  const r = await ensureHoverJob({ store, client, now: () => T0 }, job.id);
  assert.equal(r.status, "error");
  assert.equal(store.jobs[0].status, "error");
  assert.equal(store.jobs[0].error, "Hover needs to be connected again (HTTP 403: Your organization cannot create jobs)");
  assert.equal(describeFailure("server", new Error("x")), "Hover had a problem");
  assert.equal(describeFailure("network", new HoverError("network", "Could not reach Hover")), "Could not reach Hover");
});

test("it searches Hover first and creates nothing when the address is already there", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add();
  const calls: string[] = [];
  const base = fakeClient({ existing: [hj("X9", { address: { street: "100 Example Rd", city: "West Plains", state: "MO", postalCode: "65775" } })], failAlways: new HoverError("auth", "403", null, { httpStatus: 403 }) });
  const client: HoverLinkClient = { listJobs: async (q) => { calls.push("list"); return base.client.listJobs(q); }, listUsers: async () => ORG_USERS, createJob: async (a) => { calls.push("create"); return base.client.createJob(a); } };
  const r = await ensureHoverJob({ store, client, now: () => T0 }, job.id);
  assert.deepEqual(calls, ["list"]);
  assert.deepEqual(r, { status: "linked", method: "auto_match", hoverJobId: "X9" });
});

test("when the search itself is refused it still reports an error (no create, no crash)", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add();
  const created: string[] = [];
  const client: HoverLinkClient = { listJobs: async () => { throw new HoverError("auth", "403", null, { httpStatus: 403, detail: "denied" }); }, listUsers: async () => ORG_USERS, createJob: async () => { created.push("x"); return hj("H1"); } };
  const r = await ensureHoverJob({ store, client, now: () => T0 }, job.id);
  assert.equal(r.status, "error");
  assert.deepEqual(created, []);
  assert.match(store.jobs[0].error ?? "", /HTTP 403: denied/);
});

test("open fallback: Hover's own page, with the reason; the route uses it for 'open' but not for a queue retry", () => {
  assert.deepEqual(hoverFallback("service_error", "auth"), { webUrl: HOVER_NEW_JOB_URL, reason: "service_error", kind: "auth" });
  assert.deepEqual(hoverFallback("not_configured"), { webUrl: HOVER_NEW_JOB_URL, reason: "not_configured" });
  assert.match(HOVER_NEW_JOB_URL, /^https:\/\/hover\.to\//);
  const route = readFileSync("src/app/api/jobs/[jobId]/hover/route.ts", "utf8");
  assert.match(route, /parsed\.data\.action === "open" \? fallback\("service_error", r\.kind\) : Response\.json\(\{ error: "service_error"/);
  assert.match(route, /parsed\.data\.action === "open" \? fallback\("not_configured"\)/);
  const ui = readFileSync("src/app/jobs/[jobId]/open-links.tsx", "utf8");
  assert.match(ui, /body\?\.fallback/);
});

// ---------- who a Hover job is assigned to ----------
test("the real bug: Hover's token names the ORGANIZATION, so an org id is never sent as current_user_id", async () => {
  // Hover's token reply carries owner_type "orgs" and owner_id = the org's id.
  const tokenReply = { access_token: "a", refresh_token: "r", expires_in: 7200, owner_id: 785, owner_type: "orgs" };
  assert.equal(tokenReply.owner_type, "orgs");
  const store = new MemoryHoverLinkStore(); const job = store.add({ estimatorId: null, estimatorEmail: null });
  const { client, created } = fakeClient();
  await ensureHoverJob({ store, client, connectingEmail: async () => "AL@aaqualityroofing.com", now: () => T0 }, job.id);
  assert.deepEqual(created[0].assignTo, { userId: "900" });         // Al's Hover USER id from the user list, not 785
  assert.ok(!JSON.stringify(created).includes("785"));
});

test("estimator not in Hover: assigned to the admin who connected Hover, and the job says so", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add({ estimatorEmail: "nobody@example.com" });
  const { client, created } = fakeClient();
  const r = await ensureHoverJob({ store, client, connectingEmail: async () => "al@aaqualityroofing.com", now: () => T0 }, job.id);
  assert.deepEqual(created.map((c) => c.assignTo), [{ userId: "900" }]);
  assert.deepEqual(r, { status: "linked", method: "created", hoverJobId: "H1", assignedTo: "Al Boss" });
  assert.equal(store.jobs[0].assignedTo, "Al Boss");
});

test("no estimator on the job (job 2 on live): the connecting admin's own Hover user is used", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add({ estimatorId: null, estimatorEmail: null });
  const { client, created } = fakeClient();
  const r = await ensureHoverJob({ store, client, connectingEmail: async () => "al@aaqualityroofing.com", now: () => T0 }, job.id);
  assert.equal(r.status, "linked");
  assert.deepEqual(created[0].assignTo, { userId: "900" });
});

test("the connecting admin isn't a Hover user either: the first active Hover admin, else an honest error", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add({ estimatorEmail: null });
  const { client, created } = fakeClient();
  const r = await ensureHoverJob({ store, client, connectingEmail: async () => "stranger@example.com", now: () => T0 }, job.id);
  assert.equal(r.status, "linked");
  assert.deepEqual(created[0].assignTo, { userId: "900" });
  const store2 = new MemoryHoverLinkStore(); const job2 = store2.add({ estimatorEmail: null });
  const none = fakeClient({ users: [hu("1", "x@example.com")] });
  const r2 = await ensureHoverJob({ store: store2, client: none.client, connectingEmail: async () => null, now: () => T0 }, job2.id);
  assert.equal(r2.status, "error");
  assert.equal(none.created.length, 0);
});

test("if the user list can't be read, Hover is asked to match the estimator's email; with no estimator the error is reported", async () => {
  const denied = new HoverError("auth", "401", null, { httpStatus: 401, detail: "no access to users" });
  const store = new MemoryHoverLinkStore(); const job = store.add();
  const a = fakeClient({ usersError: denied });
  assert.equal((await ensureHoverJob({ store, client: a.client, now: () => T0 }, job.id)).status, "linked");
  assert.deepEqual(a.created[0].assignTo, { email: "est1@example.com" });
  const store2 = new MemoryHoverLinkStore(); const job2 = store2.add({ estimatorEmail: null });
  const b = fakeClient({ usersError: denied });
  const r = await ensureHoverJob({ store: store2, client: b.client, now: () => T0 }, job2.id);
  assert.equal(r.status === "error" && r.kind, "auth");
  assert.match(store2.jobs[0].error ?? "", /HTTP 401: no access to users/);
});

test("matching users: case-insensitive, active beats invited, deactivated never matches", () => {
  const users = [hu("1", "DANA@Example.com", { state: "invited" }), hu("2", "dana@example.com"), hu("3", "gone@example.com", { state: "deactivated" })];
  assert.equal(findHoverUser(users, "  Dana@EXAMPLE.com ")?.id, "2");
  assert.equal(findHoverUser(users, "gone@example.com"), null);
  assert.equal(findHoverUser(users, null), null);
  assert.equal(findHoverUser([users[0]], "dana@example.com")?.id, "1");
  assert.equal(chooseAssignee(users, { estimatorEmail: "x@y.com", connectingEmail: null }).assignee, null);
});

test("the user list is looked up once and kept briefly; a failed lookup is not kept", async () => {
  let calls = 0, t = 0, fail = true;
  const dir = cachedDirectory({ listUsers: async () => { calls++; if (fail) throw new Error("down"); return ORG_USERS; } }, 1000, () => t);
  await assert.rejects(dir.listUsers());
  fail = false;
  await Promise.all([dir.listUsers(), dir.listUsers()]);
  assert.equal(calls, 2);
  await dir.listUsers(); t = 500; await dir.listUsers();
  assert.equal(calls, 2);
  t = 1500; await dir.listUsers();
  assert.equal(calls, 3);
  dir.clear(); await dir.listUsers();
  assert.equal(calls, 4);
});

test("listUsers reads GET /api/v2/users page by page and keeps only people with an id and email", async () => {
  const seen: string[] = [];
  const f: FetchLike = async (url) => {
    seen.push(url);
    const page = Number(new URL(url).searchParams.get("page"));
    const results = page === 1
      ? [{ id: 1, email: "a@example.com", first_name: "A", last_name: "One", aasm_state: "activated", acl_template: "admin" }, { id: 2 }]
      : [{ id: 3, email: "c@example.com", first_name: "C", last_name: "Three", aasm_state: "invited", acl_template: "member" }];
    return new Response(JSON.stringify({ pagination: { current_page: page, total_pages: 2, total: 3 }, results }), { status: 200 });
  };
  const users = await createHoverClient({ getAccessToken: async () => "t", fetch: f }).listUsers();
  assert.deepEqual(users.map((u) => [u.id, u.email, u.admin, u.state]), [["1", "a@example.com", true, "activated"], ["3", "c@example.com", false, "invited"]]);
  assert.equal(seen.length, 2);
  assert.match(seen[0], /\/api\/v2\/users\?per_page=100&page=1$/);
});

test("Test Hover job creation: shows who would be used and which estimators are in Hover, creates no job", async () => {
  const calls: string[] = [];
  const dir = { listUsers: async () => { calls.push("users"); return ORG_USERS; } };
  const r = await checkHoverAssignment(dir, { connectingEmail: "AL@aaqualityroofing.com", estimators: [{ name: "Sam", email: "est1@example.com" }, { name: "Pat", email: "pat@example.com" }] });
  assert.deepEqual(calls, ["users"]);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.userCount, 2);
    assert.deepEqual(r.assignee, { name: "Al Boss", email: "al@aaqualityroofing.com", how: "connecting_admin" });
    assert.deepEqual(r.estimators, [{ name: "Sam", found: true, hoverName: "First901 Last901" }, { name: "Pat", found: false, hoverName: null }]);
  }
  const bad = await checkHoverAssignment({ listUsers: async () => { throw new HoverError("auth", "x", null, { httpStatus: 401, detail: "nope" }); } }, { connectingEmail: null, estimators: [] });
  assert.deepEqual(bad, { ok: false, error: "Could not list the users in Hover (HTTP 401: nope)" });
});

test("the Test Hover job creation route is admin only and the job page shows the note", () => {
  const route = readFileSync("src/app/api/hover/test/route.ts", "utf8");
  assert.match(route, /requireRole\("admin"\)/);
  assert.doesNotMatch(route, /createJob|\.create\(/);
  assert.match(readFileSync("src/app/jobs/[jobId]/open-links.tsx", "utf8"), /estimatorNotInHover/);
});
