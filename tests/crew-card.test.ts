import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCrewCard } from "../src/lib/crew/card.ts";

const production = {
  job: { id: "j1", jobNumber: 1042, stage: "scheduled", propertyAddress: "100 Oak St, West Plains", customerName: "Pat Smith" },
  trades: [{ division: "roofing", status: "scheduled", installDate: "2026-12-03" }],
  materials: { sections: [{ division: "roofing", packageTitle: "Better: architectural shingles", lines: [
    { description: "Shingles", unit: "bundle", quantity: 30, color: "Weathered Wood", specialOrder: false },
  ] }] },
} as never;
const workOrders = { orders: [
  { division: "roofing", status: "issued", notes: "Dog in yard", lines: [{ description: "Tear off", quantity: 20, unit: "sq", note: null }] },
  { division: "roofing", status: "draft", notes: "draft only", lines: [] },
] } as never;

test("card has name, estimator phone, colors, materials and work order tasks", () => {
  const c = buildCrewCard({ production, workOrders, estimator: { name: "Ed Estimator", phone: "555-0100" } });
  assert.equal(c.job.customerName, "Pat Smith");
  assert.deepEqual(c.estimator, { name: "Ed Estimator", phone: "555-0100" });
  assert.equal(c.trades[0].packageTitle, "Better: architectural shingles");
  assert.equal(c.trades[0].materials[0].color, "Weathered Wood");
  assert.equal(c.trades[0].workOrder?.tasks[0].description, "Tear off");
  assert.equal(c.trades[0].workOrder?.notes, "Dog in yard", "the issued order, not the draft");
});

test("card never carries money or customer contact fields", () => {
  const c = buildCrewCard({ production, workOrders, estimator: null });
  const json = JSON.stringify(c).toLowerCase();
  for (const word of ["price", "cost", "margin", "commission", "cents", "phone", "email"]) {
    // the only "phone" allowed is the estimator's, which is null here
    assert.ok(!json.includes(word) || (word === "phone" && json.includes('"estimator":null')), `unexpected ${word}`);
  }
});
