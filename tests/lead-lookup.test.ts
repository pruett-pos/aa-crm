import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldLookup, summarizeMatch } from "../src/lib/leads/lookup.ts";
import type { CustomerHit } from "../src/lib/leads/types.ts";
import type { PmRow } from "../src/lib/leads/routing.ts";

const hit = (over: Partial<CustomerHit> = {}): CustomerHit => ({
  id: "c1", firstName: "Dana", lastName: "Miller", phone: "(417) 555-0101", email: "d@x.com", lastEstimatorId: null,
  properties: [
    { id: "p1", street: "100 Example Rd", city: "West Plains", state: "MO", zip: "65775", market: "west_plains", jobs: [{ id: "j1", jobNumber: 4, stage: "paid_in_full" }] },
    { id: "p2", street: "9 Lake St", city: "Springfield", state: "MO", zip: "65806", market: "springfield", jobs: [{ id: "j2", jobNumber: 9, stage: "inspected" }, { id: "j3", jobNumber: 7, stage: "lost" }] },
  ],
  ...over,
});
const pms: PmRow[] = [
  { division: "roofing", market: "west_plains", userId: "pm-wp" },
  { division: "roofing", market: "springfield", userId: "pm-sg" },
  { division: "siding", market: "nw_arkansas", userId: "pm-siding-nwa" },
];

test("lookup starts at 7 digits, however the number is typed", () => {
  assert.equal(shouldLookup("417555"), false);
  assert.equal(shouldLookup("(417) 555"), false);
  assert.equal(shouldLookup("4175550"), true);
  assert.equal(shouldLookup("417-555-0101"), true);
  assert.equal(shouldLookup("1 (417) 555-0101"), true);
  assert.equal(shouldLookup("Miller"), false);
  assert.equal(shouldLookup(""), false);
});

test("banner: name, every address, and past jobs newest first with their address", () => {
  const m = summarizeMatch(hit(), { pmRows: pms, divisions: [], market: null });
  assert.equal(m.name, "Dana Miller");
  assert.deepEqual(m.addresses.map((a) => a.line), ["100 Example Rd, West Plains, MO 65775", "9 Lake St, Springfield, MO 65806"]);
  assert.deepEqual(m.pastJobs.map((j) => [j.jobNumber, j.address]), [
    [9, "9 Lake St, Springfield, MO 65806"], [7, "9 Lake St, Springfield, MO 65806"], [4, "100 Example Rd, West Plains, MO 65775"],
  ]);
});

test("route: an existing customer goes to their previous estimator, whatever the division", () => {
  const m = summarizeMatch(hit({ lastEstimatorId: "est1" }), { pmRows: pms, divisions: ["siding"], market: "west_plains" });
  assert.deepEqual(m.recommendation, { kind: "previous_estimator", userId: "est1" });
});

test("route: no previous estimator -> the division's PM in the property's market", () => {
  const m = summarizeMatch(hit(), { pmRows: pms, divisions: ["roofing"], market: "springfield" });
  assert.deepEqual(m.recommendation, { kind: "division_pm", userId: "pm-sg", division: "roofing" });
});

test("route: PM of another market is used when the property's market has none", () => {
  const m = summarizeMatch(hit(), { pmRows: pms, divisions: ["siding"], market: "west_plains" });
  assert.deepEqual(m.recommendation, { kind: "division_pm", userId: "pm-siding-nwa", division: "siding" });
});

test("route: the first division decides, and a division with no PM is 'none' (never an error)", () => {
  assert.deepEqual(summarizeMatch(hit(), { pmRows: pms, divisions: ["roofing", "siding"], market: "west_plains" }).recommendation,
    { kind: "division_pm", userId: "pm-wp", division: "roofing" });
  assert.deepEqual(summarizeMatch(hit(), { pmRows: pms, divisions: ["gutters"], market: "west_plains" }).recommendation, { kind: "none" });
});

test("route: before a division is picked the banner says to pick one; a previous estimator needs no division", () => {
  assert.deepEqual(summarizeMatch(hit(), { pmRows: pms, divisions: [], market: null }).recommendation, { kind: "pick_division" });
  assert.deepEqual(summarizeMatch(hit({ lastEstimatorId: "e" }), { pmRows: pms, divisions: [], market: null }).recommendation, { kind: "previous_estimator", userId: "e" });
});

test("route: with no market chosen yet the customer's own property market is used", () => {
  const m = summarizeMatch(hit({ properties: hit().properties.slice(1) }), { pmRows: pms, divisions: ["roofing"], market: null });
  assert.deepEqual(m.recommendation, { kind: "division_pm", userId: "pm-sg", division: "roofing" });
});

test("a customer with no properties still summarizes", () => {
  const m = summarizeMatch(hit({ properties: [] }), { pmRows: pms, divisions: ["roofing"], market: "west_plains" });
  assert.deepEqual([m.addresses, m.pastJobs], [[], []]);
});
