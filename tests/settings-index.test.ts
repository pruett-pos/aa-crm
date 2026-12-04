// The Settings index lists every settings page, once, with the same role gate the page itself uses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ROLES } from "../src/lib/auth/roles.ts";
import { SETTINGS_SECTIONS, settingsFor } from "../src/lib/settings/sections.ts";

const DIR = new URL("../src/app/settings", import.meta.url).pathname;
const pages = readdirSync(DIR).filter((n) => statSync(join(DIR, n)).isDirectory() && existsSync(join(DIR, n, "page.tsx")));

test("there is one card for every settings page, and every card points at a real page", () => {
  assert.deepEqual(SETTINGS_SECTIONS.map((s) => s.href).sort(), pages.map((p) => `/settings/${p}`).sort());
  assert.equal(new Set(SETTINGS_SECTIONS.map((s) => s.key)).size, SETTINGS_SECTIONS.length);
  for (const s of SETTINGS_SECTIONS) assert.ok(s.title && s.description, s.key);
});

test("an admin sees every card; everyone else only My settings", () => {
  assert.equal(settingsFor("admin").length, SETTINGS_SECTIONS.length);
  for (const r of ROLES.filter((x) => x !== "admin")) assert.deepEqual(settingsFor(r).map((s) => s.key), ["me"], r);
});

test("a card is shown only to roles the page itself lets in (pages without a role check are open to everyone)", () => {
  for (const s of SETTINGS_SECTIONS) {
    const src = readFileSync(join(DIR, s.href.split("/").pop()!, "page.tsx"), "utf8");
    const adminOnly = /user\.role !== "admin"/.test(src) || /role !== "admin"/.test(src);
    for (const r of ROLES) {
      if (adminOnly) assert.equal(s.show(r), r === "admin", `${s.key} for ${r}`);
      else if (s.key === "me") assert.equal(s.show(r), true);
    }
  }
});

test("the index page sends non-admins to My settings and shows admins the cards", () => {
  const src = readFileSync(join(DIR, "page.tsx"), "utf8");
  assert.match(src, /role !== "admin"\) redirect\("\/settings\/me"\)/);
  assert.match(src, /settingsFor\(user\.role\)/);
});
