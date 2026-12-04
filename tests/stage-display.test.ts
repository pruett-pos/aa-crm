import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JOB_STAGES, STAGE_DISPLAY, STAGE_GROUPS, stageDisplay, stageLabel } from "../src/lib/jobs/stage-display.ts";
import { STAGES } from "../src/lib/rules.ts";

function dbEnumStages(): string[] {
  const sql = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");
  const m = sql.match(/CREATE TYPE job_stage\s+AS ENUM \(([^)]*)\)/);
  assert.ok(m, "found job_stage enum");
  return [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
}

test("every job_stage value in the database has a display entry (and no extras)", () => {
  const db = dbEnumStages();
  assert.ok(db.length >= 17);
  for (const s of db) assert.ok(s in STAGE_DISPLAY, `missing display entry for ${s}`);
  assert.deepEqual([...JOB_STAGES].sort(), [...db].sort());
  assert.deepEqual(Object.keys(STAGE_DISPLAY).sort(), [...db].sort());
});

test("every pipeline stage in rules.ts has an entry", () => {
  for (const s of STAGES) assert.ok(s in STAGE_DISPLAY, s);
});

test("labels are plain English: non-empty, no underscores, unique", () => {
  const labels = JOB_STAGES.map((s) => STAGE_DISPLAY[s].label);
  for (const l of labels) { assert.ok(l.trim().length > 0); assert.ok(!l.includes("_"), l); }
  assert.equal(new Set(labels).size, labels.length);
});

test("groups are valid and each group is used", () => {
  for (const s of JOB_STAGES) assert.ok((STAGE_GROUPS as readonly string[]).includes(STAGE_DISPLAY[s].group));
  for (const g of STAGE_GROUPS) assert.ok(JOB_STAGES.some((s) => STAGE_DISPLAY[s].group === g), `unused group ${g}`);
});

test("examples from the brief, and an unknown stage never leaks its raw value", () => {
  assert.equal(stageLabel("claim_approved"), "Insurance approved");
  assert.equal(stageLabel("depreciation_pending"), "Waiting on depreciation check");
  const u = stageDisplay("some_future_stage");
  assert.ok(!u.label.includes("some_future_stage"));
});
