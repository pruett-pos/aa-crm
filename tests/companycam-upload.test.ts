import { test } from "node:test";
import assert from "node:assert/strict";
import { createCompanyCamClient, type FetchLike } from "../src/integrations/companycam/client.ts";
import { HANDOFF_TTL_MS, putHandoff, takeHandoff } from "../src/lib/companycam/handoff.ts";
import { MemoryCompanyCamStore } from "../src/lib/companycam/memory-store.ts";
import { UploadError, cleanCaption, uploadJobPhoto } from "../src/lib/companycam/upload.ts";

type Req = { method: string; path: string; body: any };
function fakeClient(opts: { captionFails?: boolean; uploadStatus?: number; peek?: (uri: string) => void } = {}) {
  const reqs: Req[] = [];
  const f: FetchLike = async (url, init = {}) => {
    const path = new URL(url).pathname.replace("/public_api/v1", "");
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    reqs.push({ method: init.method ?? "GET", path, body });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (path.endsWith("/photos") && init.method === "POST") {
      if (opts.uploadStatus) return json({ data: {}, errors: [{}] }, opts.uploadStatus);
      opts.peek?.(body.photo.uri);
      return json({ data: { id: 77 }, errors: [], meta: {} }, 201);
    }
    if (path.endsWith("/comments")) return opts.captionFails ? json({ data: {}, errors: [{}] }, 500) : json({ data: { id: 1 }, errors: [], meta: {} }, 201);
    return json({ data: {}, errors: [], meta: {} });
  };
  return { client: createCompanyCamClient({ token: "t", fetch: f }), reqs };
}
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
const linked = () => { const s = new MemoryCompanyCamStore(); const j = s.add({ status: "linked", projectId: "p9" }); return { s, j }; };
const url = (t: string) => `https://crm.test/api/photo-handoff/${t}`;

test("a photo goes to the job's project with a public address, then the caption becomes a comment", async () => {
  const { s, j } = linked();
  let served: { type: string; bytes: Uint8Array } | null = null;
  const { client, reqs } = fakeClient({ peek: (uri) => { served = takeHandoff(uri.split("/").pop()!); } });
  const out = await uploadJobPhoto({ store: s, client, jobId: j.id, bytes: jpeg, type: "image/jpeg", caption: "  Rotted\nfascia  ", handoffUrl: url });
  assert.deepEqual(out, { photoId: "77", captionSaved: true });
  assert.equal(reqs[0].path, "/projects/p9/photos");
  assert.match(reqs[0].body.photo.uri, /^https:\/\/crm\.test\/api\/photo-handoff\/[\w-]{40,}$/);
  assert.equal(typeof reqs[0].body.photo.captured_at, "number");
  assert.equal(reqs[1].path, "/photos/77/comments");
  assert.equal(reqs[1].body.comment.content, "Rotted fascia");
  assert.deepEqual(served && Array.from((served as { bytes: Uint8Array }).bytes), Array.from(jpeg));
});

test("the parked photo is gone after the upload, whether it worked or not", async () => {
  const { s, j } = linked();
  let tok = "";
  const ok = fakeClient({ peek: (u) => { tok = u.split("/").pop()!; } });
  await uploadJobPhoto({ store: s, client: ok.client, jobId: j.id, bytes: jpeg, type: "image/jpeg", caption: "", handoffUrl: (t) => { tok = t; return url(t); } });
  assert.equal(takeHandoff(tok), null);
  const bad = fakeClient({ uploadStatus: 500 });
  await assert.rejects(uploadJobPhoto({ store: s, client: bad.client, jobId: j.id, bytes: jpeg, type: "image/jpeg", caption: "", handoffUrl: (t) => { tok = t; return url(t); } }), { code: "service_error" });
  assert.equal(takeHandoff(tok), null);
});

test("a failed caption keeps the photo and says so", async () => {
  const { s, j } = linked();
  const { client } = fakeClient({ captionFails: true });
  const out = await uploadJobPhoto({ store: s, client, jobId: j.id, bytes: jpeg, type: "image/jpeg", caption: "Hail hits", handoffUrl: url });
  assert.deepEqual(out, { photoId: "77", captionSaved: false });
});

test("refuses: no CompanyCam, unlinked job, wrong type, empty, too large", async () => {
  const { s, j } = linked();
  const { client, reqs } = fakeClient();
  const base = { store: s, client, jobId: j.id, bytes: jpeg, type: "image/jpeg", caption: "", handoffUrl: url };
  await assert.rejects(uploadJobPhoto({ ...base, client: null }), { code: "not_configured" });
  const other = s.add({ status: "none" });
  await assert.rejects(uploadJobPhoto({ ...base, jobId: other.id }), { code: "not_linked" });
  await assert.rejects(uploadJobPhoto({ ...base, type: "application/pdf" }), { code: "bad_type" });
  await assert.rejects(uploadJobPhoto({ ...base, bytes: new Uint8Array(0) }), { code: "empty" });
  await assert.rejects(uploadJobPhoto({ ...base, bytes: new Uint8Array(10 * 1024 * 1024 + 1) }), (e) => e instanceof UploadError && e.code === "too_large");
  assert.equal(reqs.length, 0);
});

test("handoff tokens work once and expire", () => {
  const t0 = 1_000_000;
  const a = putHandoff(jpeg, "image/jpeg", t0)!;
  assert.deepEqual(takeHandoff(a, t0 + 1000)?.type, "image/jpeg");
  assert.equal(takeHandoff(a, t0 + 2000), null);
  const b = putHandoff(jpeg, "image/jpeg", t0)!;
  assert.equal(takeHandoff(b, t0 + HANDOFF_TTL_MS), null);
  assert.equal(takeHandoff("nope"), null);
});

test("captions lose control characters and are capped at 200", () => {
  assert.equal(cleanCaption("a\u0000b\tc"), "a b c");
  assert.equal(cleanCaption("x".repeat(500)).length, 200);
});
