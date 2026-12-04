import { test } from "node:test";
import assert from "node:assert/strict";
import { presentationView, nextPresentationStep, postSignStep } from "../src/lib/contracts/present.ts";
import { combineSelections } from "../src/lib/contracts/select.ts";
import type { StoredScope } from "../src/lib/scopes/types.ts";

const scope = (division: string, tier: string, saleCents: number, over: Partial<StoredScope> = {}): StoredScope => ({
  id: `${division}-${tier}`, selected: false, division: division as never, tier: tier as never, title: `${tier} pkg`,
  targetMarginBps: 4321, costCents: 777_001, saleCents, marginBps: 4321,
  items: [{ kind: "material", sortOrder: 0, productId: "p1", description: "Shingles", quantity: 30, unitCostCents: 987_654, unitPriceCents: 1_234_567, color: null, unit: "sq" }],
  ...over,
});

test("presentation view leaks no cost, margin or commission", () => {
  const view = presentationView([scope("roofing", "good", 900_000), scope("roofing", "best", 1_500_000)], [{ division: "roofing", selectedTier: null }]);
  const json = JSON.stringify(view);
  for (const bad of ["costCents", "unitCostCents", "marginBps", "targetMarginBps", "commission", "unitPriceCents", "777001", "987654", "1234567", "4321"]) {
    assert.ok(!json.includes(bad), `leaked ${bad}`);
  }
  assert.equal(view[0].options.length, 2);
  assert.deepEqual(view[0].options.map((o) => o.tier), ["good", "best"]);
  assert.equal(view[0].options[0].monthlyCents, null);
});

test("unpriced or empty packages are not offered", () => {
  const view = presentationView([scope("roofing", "good", 0), scope("roofing", "better", 5, { items: [] })], [{ division: "roofing", selectedTier: null }]);
  assert.equal(view[0].options.length, 0);
});

test("next step: choose each trade, prepare, sign, signed", () => {
  const t = (a: string | null, b: string | null) => [{ division: "roofing" as const, selectedTier: a as never }, { division: "gutters" as const, selectedTier: b as never }];
  assert.deepEqual(nextPresentationStep({ trades: t("good", null), document: null }), { kind: "choose", division: "gutters" });
  assert.deepEqual(nextPresentationStep({ trades: t("good", "best"), document: null }), { kind: "prepare" });
  assert.deepEqual(nextPresentationStep({ trades: t("good", "best"), document: { status: "draft" } }), { kind: "sign" });
  assert.deepEqual(nextPresentationStep({ trades: t("good", "best"), document: { status: "signed" } }), { kind: "signed" });
});

test("deposit step follows the existing deposit rule", () => {
  const small = combineSelections([{ ...scope("roofing", "good", 100_000), division: "roofing" }], new Set());
  const big = combineSelections([{ ...scope("roofing", "good", 900_000), division: "roofing" }], new Set());
  assert.equal(postSignStep(small), small.depositRequiredCents > 0 ? "deposit" : "done");
  assert.equal(postSignStep(big), "deposit");
  assert.equal(postSignStep({ depositRequiredCents: 0 }), "done");
});

test("changing the choice for a trade changes the contract total and the deposit step", () => {
  const pick = (cents: number) => combineSelections([{ ...scope("roofing", "x", cents), division: "roofing" }], new Set());
  const good = pick(400_000);
  const best = pick(1_500_000);
  assert.equal(good.contractCents, 400_000);
  assert.equal(postSignStep(good), "done");
  assert.equal(best.contractCents, 1_500_000);
  assert.equal(postSignStep(best), "deposit");
});
