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
  const enPaths = new Set(paths(en.crew));
  for (const p of paths(ru)) assert.ok(enPaths.has(p), `ru has ${p} that en.crew lacks`);
});

test("Russian is used where present and English is the fallback", () => {
  const strings = crewStrings("ru");
  assert.notEqual(strings.punch.complete, en.crew.punch.complete);
  const merged = mergeStrings({ a: "x", b: { c: "y", d: "z" } }, { b: { c: "Y" } });
  assert.deepEqual(merged, { a: "x", b: { c: "Y", d: "z" } });
  assert.equal(crewStrings("en"), en.crew);
  assert.equal(crewStrings(undefined), en.crew);
  assert.equal(parseLang("fr"), "en");
});

test("punch label: Russian when chosen and present, else English", () => {
  const item = { labelEn: "Clean up", labelRu: "Уборка" };
  assert.equal(punchLabel(item, "ru"), "Уборка");
  assert.equal(punchLabel(item, "en"), "Clean up");
  assert.equal(punchLabel({ labelEn: "Clean up", labelRu: " " }, "ru"), "Clean up");
  assert.equal(punchLabel({ labelEn: "Clean up", labelRu: null }, "ru"), "Clean up");
});
