// "Place pin on the roof": a person chooses the building, so the address lookup and the distance check are skipped.
// Google is NEVER called from tests: every request goes to the fake below.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createGoogleSolarClient, type FetchLike } from "../src/integrations/google-solar/client.ts";
import { PIN_OFFER_ERRORS, canPlacePin, fetchEstimateForJob, pinStartCenter } from "../src/lib/aerial/logic.ts";
import { MemoryAerialStore } from "../src/lib/aerial/memory-store.ts";
import { MAP_PX, MAX_ZOOM, MIN_ZOOM, clampZoom, latLngToPixel, panCenter, pixelToLatLng, validLatLng } from "../src/lib/aerial/pin-geometry.ts";
import { ROLES } from "../src/lib/auth/roles.ts";
import { setLogSinks } from "../src/lib/ops/log.ts";

setLogSinks({ info: () => undefined, error: () => undefined });
const KEY = "AIza-test-key-do-not-log";
const ADDRESS_POINT = { lat: 36.7281, lng: -91.8524 };
const RURAL_HOUSE = { lat: 36.7311, lng: -91.8524 }; // about 330 m north of where the address geocodes
const seg = (a: number, d: number, az: number) => ({ pitchDegrees: d, azimuthDegrees: az, stats: { areaMeters2: a, groundAreaMeters2: a * 0.9 } });
const building = (center: { lat: number; lng: number }) => ({
  name: "buildings/x", center: { latitude: center.lat, longitude: center.lng }, imageryDate: { year: 2024, month: 6, day: 9 }, imageryQuality: "HIGH",
  solarPotential: { wholeRoofStats: { areaMeters2: 226.4 }, roofSegmentStats: [seg(113.2, 26.57, 180), seg(113.2, 26.57, 0)] },
});
const PNG = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);

function fakeGoogle(o: { geocode?: Response; solarAt?: { lat: number; lng: number } | null } = {}) {
  const calls: string[] = [];
  const urls: string[] = [];
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
  const f: FetchLike = async (url) => {
    const u = new URL(url);
    urls.push(url);
    assert.equal(u.searchParams.get("key"), KEY);
    if (u.pathname === "/maps/api/geocode/json") { calls.push("geocode"); return o.geocode ? o.geocode.clone() : json({ status: "OK", results: [{ geometry: { location: ADDRESS_POINT, location_type: "ROOFTOP" } }] }); }
    if (u.pathname === "/v1/buildingInsights:findClosest") {
      calls.push(`solar:${u.searchParams.get("location.latitude")},${u.searchParams.get("location.longitude")}`);
      const at = o.solarAt === undefined ? RURAL_HOUSE : o.solarAt;
      return at ? json(building(at)) : json({ error: { code: 404, status: "NOT_FOUND" } }, 404);
    }
    if (u.pathname === "/maps/api/staticmap") { calls.push(`image:${u.searchParams.get("zoom")}`); return new Response(PNG, { status: 200, headers: { "content-type": "image/png" } }); }
    throw new Error(`unknown ${u.pathname}`);
  };
  const logs: unknown[] = [];
  return { client: createGoogleSolarClient({ apiKey: KEY, fetch: f, log: async (e) => { logs.push(e); } }), calls, urls, logs };
}
const noWait = async () => undefined;
function setup(g = fakeGoogle()) {
  const store = new MemoryAerialStore();
  store.userNames.set("u-csr", "Casey CSR");
  const job = store.addJob();
  const run = (opts: Parameters<typeof fetchEstimateForJob>[2] = {}) => fetchEstimateForJob({ store, client: g.client, sleep: noWait }, job.id, opts);
  return { store, job, run, ...g };
}
const PIN = { ...RURAL_HOUSE, by: "u-csr" };

test("without a pin a house 330 m from the address is refused (too far)", async () => {
  const t = setup();
  assert.deepEqual(await t.run(), { status: "no_data", reason: "too_far", attempts: 1 });
});

test("with a pin the same house is accepted, with NO geocoding and no distance check", async () => {
  const t = setup();
  await t.run();
  const r = await t.run({ pin: PIN });
  assert.equal(r.status, "ok");
  assert.deepEqual(t.calls.filter((c) => c === "geocode"), ["geocode"], "only the first (pin-less) run geocoded");
  assert.ok(t.calls.includes(`solar:${RURAL_HOUSE.lat.toFixed(6)},${RURAL_HOUSE.lng.toFixed(6)}`), "Google was asked at the pin");
  const e = (await t.store.getEstimate(t.job.propertyId))!;
  assert.equal(e.status, "ok");
  assert.equal(e.confidence, "high", "a person chose the building, so confidence follows the imagery");
  assert.equal(e.error, null);
});

test("a pin on a fresh job (no earlier result, no appointment) fetches too, and never touches the geocoder", async () => {
  const t = setup();
  t.job.appointmentAt = null;
  const r = await t.run({ pin: PIN });
  assert.equal(r.status, "ok");
  assert.ok(!t.calls.includes("geocode"));
});

test("the pin is saved with who and when, and the card can say who pinned it", async () => {
  const t = setup();
  await t.run({ pin: PIN });
  const e = (await t.store.getEstimate(t.job.propertyId))!;
  assert.equal(e.pin?.byName, "Casey CSR");
  assert.equal(e.pin?.lat, RURAL_HOUSE.lat);
  assert.ok(e.pin?.at);
});

test("a pin replaces an earlier 'too far' result and the pin survives Fetch again, which then uses it instead of the address", async () => {
  const t = setup();
  assert.equal((await t.run()).status, "no_data");
  await t.run({ pin: PIN });
  const before = t.calls.filter((c) => c === "geocode").length;
  const again = await t.run({ force: true });
  assert.equal(again.status, "ok");
  assert.equal(t.calls.filter((c) => c === "geocode").length, before, "Fetch again did not geocode: it reused the pin");
  assert.equal((await t.store.getEstimate(t.job.propertyId))!.pin?.lat, RURAL_HOUSE.lat, "pin kept");
});

test("no building at the pin is saved as no data and the pin is kept", async () => {
  const t = setup(fakeGoogle({ solarAt: null }));
  assert.deepEqual(await t.run({ pin: PIN }), { status: "no_data", reason: "no_building", attempts: 1 });
  const e = (await t.store.getEstimate(t.job.propertyId))!;
  assert.equal(e.status, "no_data");
  assert.ok(e.pin);
});

test("the other skip rules still apply to a pin", async () => {
  const t = setup();
  t.store.settings.enabled = false;
  assert.deepEqual(await t.run({ pin: PIN }), { status: "skipped", reason: "disabled" });
  t.store.settings.enabled = true;
  const cr = t.store.addJob({ jobType: "condition_report" });
  assert.deepEqual(await fetchEstimateForJob({ store: t.store, client: t.client, sleep: noWait }, cr.id, { pin: PIN }), { status: "skipped", reason: "condition_report" });
  const siding = t.store.addJob({ divisions: ["siding"] });
  assert.deepEqual(await fetchEstimateForJob({ store: t.store, client: t.client, sleep: noWait }, siding.id, { pin: PIN }), { status: "skipped", reason: "no_roofing" });
  assert.deepEqual(await fetchEstimateForJob({ store: t.store, client: null, sleep: noWait }, t.job.id, { pin: PIN }), { status: "skipped", reason: "not_configured" });
});

test("who may pin: admin, CSR, the job's own estimator; nobody else", () => {
  const job = { estimatorId: "e1" };
  for (const role of ROLES) {
    const expected = role === "admin" || role === "csr";
    assert.equal(canPlacePin({ id: "x", role }, job), expected, role);
  }
  assert.equal(canPlacePin({ id: "e1", role: "estimator" }, job), true);
  assert.equal(canPlacePin({ id: "e2", role: "estimator" }, job), false, "another estimator");
  assert.equal(canPlacePin({ id: "e1", role: "estimator" }, { estimatorId: null }), false);
  assert.equal(canPlacePin({ id: "e1", role: "production_manager" }, job), false);
  assert.equal(canPlacePin({ id: "e1", role: "crew_leader" }, job), false);
  assert.equal(canPlacePin({ id: "e1", role: "accounting" }, job), false);
});

test("the pin is offered for 'too far', 'imprecise', 'not found' and 'no building' results", () => {
  assert.ok(PIN_OFFER_ERRORS.has("The closest building Google found is too far from this address"));
  assert.equal(PIN_OFFER_ERRORS.size, 4);
  assert.ok(!PIN_OFFER_ERRORS.has("Google rejected the API key"));
});

test("where the map opens: saved pin, then the estimate, then the address, then the town; null when Google has nothing", async () => {
  const t = setup();
  assert.equal((await pinStartCenter({ store: t.store, client: t.client }, t.job))?.source, "address");
  assert.equal(await pinStartCenter({ store: t.store, client: null }, t.job), null);
  const nowhere = fakeGoogle({ geocode: new Response(JSON.stringify({ status: "ZERO_RESULTS", results: [] })) });
  const t2 = setup(nowhere);
  assert.equal(await pinStartCenter({ store: t2.store, client: t2.client }, t2.job), null);
  await t.run({ pin: PIN });
  assert.deepEqual(await pinStartCenter({ store: t.store, client: t.client }, t.job), { lat: RURAL_HOUSE.lat, lng: RURAL_HOUSE.lng, source: "pin" });
});

test("the key, address and coordinates never reach the call log (also for map pictures at other zooms)", async () => {
  const t = setup();
  await t.client.satelliteImage(RURAL_HOUSE.lat, RURAL_HOUSE.lng, 18);
  await t.run({ pin: PIN });
  const text = JSON.stringify(t.logs);
  assert.ok(!text.includes(KEY));
  assert.ok(!text.includes(String(RURAL_HOUSE.lat).slice(0, 6)) && !text.includes("36.73"));
  assert.ok(t.calls.includes("image:18"));
});

test("a broken database never escapes a pin fetch", async () => {
  const t = setup();
  t.store.failWrites = true;
  assert.equal((await t.run({ pin: PIN })).status, "error");
});

// ---- map math ----
test("pixelToLatLng and latLngToPixel are inverses, and the center pixel is the center", () => {
  const c = { lat: 36.7311, lng: -91.8524 };
  for (const zoom of [17, 19, 21]) {
    const mid = pixelToLatLng(c, zoom, MAP_PX / 2, MAP_PX / 2);
    assert.ok(Math.abs(mid.lat - c.lat) < 1e-9 && Math.abs(mid.lng - c.lng) < 1e-9);
    const p = pixelToLatLng(c, zoom, 100, 500);
    const back = latLngToPixel(c, zoom, p);
    assert.ok(Math.abs(back.x - 100) < 1e-6 && Math.abs(back.y - 500) < 1e-6);
  }
});
test("at zoom 20 one pixel is about 0.11 m at this latitude, and a tap right of center is east, below is south", () => {
  const c = { lat: 36.73, lng: -91.85 };
  const east = pixelToLatLng(c, 20, MAP_PX / 2 + 100, MAP_PX / 2);
  const metersEast = (east.lng - c.lng) * 111_320 * Math.cos((c.lat * Math.PI) / 180);
  assert.ok(metersEast > 10 && metersEast < 12, `100 px east is ${metersEast.toFixed(1)} m`);
  assert.ok(Math.abs(east.lat - c.lat) < 1e-9);
  const south = pixelToLatLng(c, 20, MAP_PX / 2, MAP_PX / 2 + 100);
  assert.ok(south.lat < c.lat);
});
test("panning moves the center, zoom is clamped, and bad points are rejected", () => {
  const c = { lat: 36.73, lng: -91.85 };
  const up = panCenter(c, 19, 0, -160);
  assert.ok(up.lat > c.lat && Math.abs(up.lng - c.lng) < 1e-9);
  assert.equal(clampZoom(5), MIN_ZOOM);
  assert.equal(clampZoom(99), MAX_ZOOM);
  assert.equal(clampZoom(NaN), 19);
  assert.equal(validLatLng({ lat: 36, lng: -91 }), true);
  for (const bad of [{ lat: NaN, lng: 0 }, { lat: 91, lng: 0 }, { lat: 0, lng: 181 }, { lat: "36", lng: 1 }, { lat: Infinity, lng: 0 }, { lat: undefined, lng: 1 }]) assert.equal(validLatLng(bad as never), false);
});

// ---- the routes ----
test("every pin route checks the role and the job's pin permission, and the audit entry carries no coordinates", () => {
  const read = (p: string) => readFileSync(new URL(`../src/app/api/jobs/[jobId]/${p}`, import.meta.url), "utf8");
  for (const p of ["pin-start/route.ts", "pin-map/route.ts", "aerial/pin/route.ts"]) {
    const s = read(p);
    assert.match(s, /requireRole\("admin", "csr", "estimator"\)/, p);
    assert.match(s, /canPlacePin\(check\.user, job\)/, p);
  }
  const post = read("aerial/pin/route.ts");
  assert.match(post, /action: "aerial\.pinned"/);
  assert.ok(!/summary:[^\n]*\blat\b/.test(post) && !/details: \{[^}]*lat/.test(post));
  assert.match(post, /validLatLng/);
});
