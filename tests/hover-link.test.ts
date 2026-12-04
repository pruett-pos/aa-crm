import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { HoverError, createHoverClient, CAPTURE_ONLY_DELIVERABLE_ID, type FetchLike, type HoverJob } from "../src/integrations/hover/client.ts";
import { ensureHoverJob, type HoverLinkClient } from "../src/lib/hover/link.ts";
import { MemoryHoverLinkStore } from "../src/lib/hover/link-memory-store.ts";
import { shouldPrepareHoverJob } from "../src/lib/hover/trigger.ts";
import { MAX_ATTEMPTS } from "../src/lib/companycam/logic.ts";
import { companyCamLinks, hoverLinks, isPhoneOrTablet } from "../src/lib/links/open.ts";

type CreateArg = Parameters<HoverLinkClient["createJob"]>[0];
const hj = (id: string, over: Partial<HoverJob> = {}): HoverJob => ({
  id, webUrl: null, name: null, state: "draft", externalId: null, address: { street: null, city: null, state: null, postalCode: null }, models: [], ...over,
});
function fakeClient(over: { existing?: HoverJob[]; failFirstWith?: HoverError; failAlways?: HoverError } = {}) {
  const created: CreateArg[] = [];
  let n = 0;
  const client: HoverLinkClient = {
    async listJobs() { return over.existing ?? []; },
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

test("creates a Hover job from the customer, assigned to the estimator's email", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add();
  const { client, created } = fakeClient();
  const r = await ensureHoverJob({ store, client, now: () => T0 }, job.id);
  assert.deepEqual(r, { status: "linked", method: "created", hoverJobId: "H1" });
  assert.deepEqual(created[0].assignTo, { email: "est1@example.com" });
  assert.deepEqual(created[0].customer, { name: "Dana Miller", email: "dana@example.com", phone: "417-555-0100" });
  assert.equal(created[0].externalId, "AA-1");
  assert.equal(store.jobs[0].status, "linked");
  assert.equal(store.jobs[0].webUrl, "https://hover.to/3d/H1");
  assert.equal((await ensureHoverJob({ store, client }, job.id)).status, "already_linked");
});

test("falls back to the Hover user who connected the app when Hover rejects the estimator's email", async () => {
  const store = new MemoryHoverLinkStore(); const job = store.add();
  const { client, created } = fakeClient({ failFirstWith: new HoverError("bad_request", "422") });
  const r = await ensureHoverJob({ store, client, fallbackUserId: async () => "42", now: () => T0 }, job.id);
  assert.equal(r.status, "linked");
  assert.deepEqual(created.map((c) => c.assignTo), [{ email: "est1@example.com" }, { userId: "42" }]);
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
