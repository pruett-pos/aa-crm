import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultSquares, dominantPitch } from "../src/lib/measurements/defaults.ts";
import { DEFAULT_WASTE_PCT } from "../src/lib/rules.ts";

test("dominant pitch is the one covering the most area", () => {
  assert.equal(dominantPitch([{ pitch: "4/12", areaSqft: 300, percent: null }, { pitch: "8/12", areaSqft: 1800, percent: null }]), "8/12");
  assert.equal(dominantPitch([]), null);
});

test("ties go to the first pitch listed", () => {
  assert.equal(dominantPitch([{ pitch: "6/12", areaSqft: 500, percent: null }, { pitch: "7/12", areaSqft: 500, percent: null }]), "6/12");
});

test("default squares add the default waste, and are null without a measurement", () => {
  assert.equal(DEFAULT_WASTE_PCT, 10);
  assert.equal(defaultSquares(2000), 22);
  assert.equal(defaultSquares(2000, 15), 23);
  assert.equal(defaultSquares(null), null);
  assert.equal(defaultSquares(0), null);
});
