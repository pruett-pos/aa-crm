import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { en } from "../src/i18n/en.ts";
import { ru } from "../src/i18n/ru.ts";
import { crewStrings, mergeStrings, punchLabel, parseLang } from "../src/i18n/crew.ts";

function paths(o: unknown, prefix = ""): string[] {
  if (typeof o !== "object" || o === null) return [prefix];
  return Object.entries(o).flatMap(([k, v]) => paths(v, prefix ? `${prefix}.${k}` : k));
}

test("ru.ts starts with the native-speaker review warning", () => {
  const head = readFileSync(new URL("../src/i18n/ru.ts", import.meta.url), "utf8").split("\n").slice(0, 12).join("\n");
  assert.match(head, /NATIVE RUSSIAN SPEAKER/);
});

test("every Russian key exists in en.crew and has the same kind of value", () => {
  const enPaths = new Set(paths(crewStrings("en")));
  for (const p of paths(ru)) assert.ok(enPaths.has(p), `ru has ${p} that en.crew lacks`);
});

test("Russian is used where present and English is the fallback", () => {
  const strings = crewStrings("ru");
  assert.notEqual(strings.punch.complete, en.crew.punch.complete);
  const merged = mergeStrings({ a: "x", b: { c: "y", d: "z" } }, { b: { c: "Y" } });
  assert.deepEqual(merged, { a: "x", b: { c: "Y", d: "z" } });
  assert.equal(crewStrings("en"), crewStrings(undefined));
  assert.equal(crewStrings("en").punch, en.crew.punch);
  assert.equal(parseLang("fr"), "en");
});

test("punch label: Russian when chosen and present, else English", () => {
  const item = { labelEn: "Clean up", labelRu: "Уборка" };
  assert.equal(punchLabel(item, "ru"), "Уборка");
  assert.equal(punchLabel(item, "en"), "Clean up");
  assert.equal(punchLabel({ labelEn: "Clean up", labelRu: " " }, "ru"), "Clean up");
  assert.equal(punchLabel({ labelEn: "Clean up", labelRu: null }, "ru"), "Clean up");
});

// ---- production page (Part 5) ----

const PROD_DIR = "../src/app/jobs/[jobId]/production/";
const src = (f: string) => readFileSync(new URL(PROD_DIR + f, import.meta.url), "utf8");

test("English crew strings include the production blocks, unchanged", () => {
  const en2 = crewStrings("en");
  assert.equal(en2.production, en.production);
  assert.equal(en2.photos, en.photos);
  assert.equal(en2.workorders, en.workorders);
});

test("everything a crew leader sees on the production page has Russian text", () => {
  const ru2 = crewStrings("ru");
  const en2 = crewStrings("en");
  const needed = [
    "production.pageTitle", "production.backToJob", "production.openCloseout", "production.status.in_production", "production.status.scheduled",
    "production.status.complete", "production.notReady", "production.installDate", "production.crewLeader", "production.noCrew", "production.start",
    "production.complete", "production.saved", "production.conflict", "production.conflictItem", "production.thatCrew", "production.tradesTitle",
    "production.errors.forbidden", "production.errors.generic", "production.errors.rate_limited",
    "photos.title", "photos.open", "photos.count", "photos.latest", "photos.none", "photos.loading", "photos.unavailable",
    "workorders.title", "workorders.none", "workorders.status.draft", "workorders.status.issued", "workorders.issuedOn", "workorders.tasks",
    "workorders.notes", "workorders.quantity", "workorders.unit", "workorders.unitPlaceholder", "workorders.openPdf", "workorders.errors.generic",
  ];
  const get = (o: unknown, p: string) => p.split(".").reduce<unknown>((a, k) => (a as Record<string, unknown>)[k], o);
  for (const p of needed) {
    const r = get(ru2, p), e = get(en2, p);
    assert.ok(r !== undefined, `missing ${p}`);
    if (typeof r === "string") assert.notEqual(r, e, `${p} is still English`);
  }
  assert.match(ru2.production.status.in_production, /[а-я]/i);
  assert.match(ru2.production.conflictItem(12, "Кровля"), /12/);
  assert.match(ru2.production.conflict("Иван", "объект 3"), /Иван/);
});

test("admin-only production controls fall back to English", () => {
  assert.equal(crewStrings("ru").production.recordOrder, en.production.recordOrder);
});

test("the Russian production strings carry a review marker", () => {
  const text = readFileSync(new URL("../src/i18n/ru.ts", import.meta.url), "utf8");
  assert.match(text, /NEW \(Dec 2026\): production page strings below need native-speaker review/);
});

test("production components take their words from crewStrings, never straight from en", () => {
  for (const f of ["production-client.tsx", "photos-panel.tsx", "workorder-panel.tsx", "page.tsx"]) {
    const t = src(f);
    assert.doesNotMatch(t, /from "@\/i18n\/en\.ts"/, `${f} imports en directly`);
    assert.match(t, /crewStrings/, `${f} should use crewStrings`);
  }
  assert.doesNotMatch(src("workorder-panel.tsx"), /placeholder="ea"/);
  assert.doesNotMatch(src("production-client.tsx"), /"That crew leader"|`job \$\{/);
});

test("the production page gives Russian only to crew leaders", () => {
  const t = src("page.tsx");
  assert.match(t, /user\.role === "crew_leader" \? \(user\.preferredLang \?\? "en"\) : "en"/);
});
