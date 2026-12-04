// Roofus daily welcome: once per user per company-time day, the day boundary, the quote rotation and the voice preference.
// The last tests run the real store against Postgres and need TEST_DATABASE_URL (skipped without it, like migrate-db.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { firstName, greetingFor, longDate } from "../src/lib/roofus/greeting.ts";
import { loadGreeting, markGreetingSeen, setRoofusVoice, type RoofusStore } from "../src/lib/roofus/service.ts";
import { ROOFUS_QUOTES, quoteForDate } from "../src/lib/roofus/quotes.ts";
import { loadMigrations, runMigrations } from "../src/lib/migrate/runner.ts";
import { SIGNATURES } from "../src/lib/migrate/signatures.ts";

/** In-memory store with the same contract as the Prisma one. */
function fakeStore() {
  const rows = new Map<string, { seenOn: string | null; voice: boolean }>();
  const store: RoofusStore = {
    async get(id) { return rows.get(id) ?? null; },
    async markSeen(id, date) {
      const r = rows.get(id) ?? { seenOn: null, voice: true };
      rows.set(id, r);
      if (r.seenOn !== null && r.seenOn >= date) return false;
      r.seenOn = date;
      return true;
    },
    async setVoice(id, on) { const r = rows.get(id) ?? { seenOn: null, voice: true }; r.voice = on; rows.set(id, r); },
  };
  return { store, rows };
}
const ann = { id: "u1", fullName: "Ann Marie Smith" };
const bob = { id: "u2", fullName: "Bob" };
const MORNING = new Date("2026-12-04T14:00:00Z"); // 8 AM Central, Friday Dec 4

// ---- once per day per user ----
test("shows once per user per day: first load shows, after closing it does not, another user still sees it", async () => {
  const { store } = fakeStore();
  assert.equal((await loadGreeting(store, ann, MORNING)).show, true);
  assert.equal(await markGreetingSeen(store, ann.id, MORNING), true);
  assert.equal((await loadGreeting(store, ann, MORNING)).show, false);
  assert.equal((await loadGreeting(store, ann, new Date("2026-12-05T04:00:00Z"))).show, false, "10 PM Central Dec 4 is still Dec 4");
  assert.equal((await loadGreeting(store, bob, MORNING)).show, true);
});

test("comes back the next company-time day", async () => {
  const { store } = fakeStore();
  await markGreetingSeen(store, ann.id, MORNING);
  assert.equal((await loadGreeting(store, ann, new Date("2026-12-05T14:00:00Z"))).show, true);
});

test("closing twice is harmless and an older day never replaces a newer one", async () => {
  const { store, rows } = fakeStore();
  assert.equal(await markGreetingSeen(store, ann.id, MORNING), true);
  assert.equal(await markGreetingSeen(store, ann.id, MORNING), false);
  assert.equal(await markGreetingSeen(store, ann.id, new Date("2026-12-03T14:00:00Z")), false);
  assert.equal(rows.get(ann.id)!.seenOn, "2026-12-04");
});

// ---- company-time day boundary ----
test("the day rolls over at midnight Central, not UTC (winter, CST = UTC-6)", () => {
  const g = (iso: string) => greetingFor({ fullName: "A", now: new Date(iso), seenOn: null, voice: true }).date;
  assert.equal(g("2026-12-04T05:59:59Z"), "2026-12-03");
  assert.equal(g("2026-12-04T06:00:00Z"), "2026-12-04");
});
test("the day rolls over at midnight Central (summer, CDT = UTC-5)", () => {
  const g = (iso: string) => greetingFor({ fullName: "A", now: new Date(iso), seenOn: null, voice: true }).date;
  assert.equal(g("2026-07-04T04:59:59Z"), "2026-07-03");
  assert.equal(g("2026-07-04T05:00:00Z"), "2026-07-04");
});
test("daylight-saving change days still advance one date at a time", () => {
  const g = (iso: string) => greetingFor({ fullName: "A", now: new Date(iso), seenOn: null, voice: true }).date;
  assert.equal(g("2026-03-08T05:59:00Z"), "2026-03-07"); // spring forward is 2 AM on Mar 8 (UTC-6 until 08:00Z)
  assert.equal(g("2026-03-08T06:00:00Z"), "2026-03-08");
  assert.equal(g("2026-11-01T04:59:00Z"), "2026-10-31"); // fall back is 2 AM on Nov 1 (CDT until 07:00Z)
  assert.equal(g("2026-11-01T05:00:00Z"), "2026-11-01");
});
test("a card seen late on a company day is not shown again after UTC midnight but is shown after Central midnight", async () => {
  const { store } = fakeStore();
  await markGreetingSeen(store, ann.id, new Date("2026-12-04T23:30:00Z")); // 5:30 PM Central
  assert.equal((await loadGreeting(store, ann, new Date("2026-12-05T01:00:00Z"))).show, false); // 7 PM Central, already Dec 5 in UTC
  assert.equal((await loadGreeting(store, ann, new Date("2026-12-05T06:00:00Z"))).show, true);
});

// ---- the card's content ----
test("the greeting uses the first name, the long date and today's quote, and the speech reads all of them", () => {
  const g = greetingFor({ fullName: "Ann Marie Smith", now: MORNING, seenOn: null, voice: true });
  assert.equal(g.title, "Good morning, Ann!");
  assert.equal(g.dateLabel, "Friday, December 4");
  assert.deepEqual(g.quote, quoteForDate("2026-12-04"));
  for (const part of [g.title, g.dateLabel, g.quote.text]) assert.ok(g.speech.includes(part), part);
  assert.ok(!g.speech.includes("Roofus."), "Roofus does not sign his own lines");
  const day = dates(2027, 30).find((d) => quoteForDate(d).author !== "Roofus")!;
  const other = greetingFor({ fullName: "Ann", now: new Date(`${day}T18:00:00Z`), seenOn: null, voice: true });
  assert.ok(other.speech.endsWith(`${other.quote.author}.`), "other authors are named");
  assert.equal(firstName("  Bob  "), "Bob");
  assert.equal(longDate("2027-01-01"), "Friday, January 1");
});

// ---- quoteForDate rotation ----
// NOTE: AL expects 365 quotes; the approved list on roofus-assets has fewer. These tests assert what is true for the list
// as it stands and scale with it: once the list reaches 365, a non-leap year will show 365 different quotes (see the last test).
function dates(year: number, days: number) { return Array.from({ length: days }, (_, i) => new Date(Date.UTC(year, 0, 1 + i)).toISOString().slice(0, 10)); }

test("every quote in the list is different", () => {
  assert.equal(new Set(ROOFUS_QUOTES.map((q) => q.text)).size, ROOFUS_QUOTES.length);
});
test("quotes walk the list in order and a year uses every quote, as many different ones as the list has (up to 365)", () => {
  const year = dates(2027, 365).map((d) => quoteForDate(d).text);
  assert.equal(new Set(year).size, Math.min(365, ROOFUS_QUOTES.length));
  assert.equal(year[0], ROOFUS_QUOTES[0].text);
  assert.equal(year[1], ROOFUS_QUOTES[1].text);
});
test("two days in a row never show the same quote, across year ends and leap years", () => {
  for (const y of [2026, 2027, 2028]) {
    const all = [...dates(y, y === 2028 ? 366 : 365), `${y + 1}-01-01`];
    for (let i = 1; i < all.length; i++) assert.notEqual(quoteForDate(all[i]).text, quoteForDate(all[i - 1]).text, all[i]);
  }
});
test("the same date always gives the same quote, and the list restarts after exactly its length", () => {
  const n = ROOFUS_QUOTES.length;
  assert.deepEqual(quoteForDate("2027-06-15"), quoteForDate("2027-06-15"));
  const d = dates(2027, 365);
  assert.equal(quoteForDate(d[0]).text, quoteForDate(d[n]).text);
});
test("with a full 365-quote list a non-leap year shows 365 different quotes", { skip: ROOFUS_QUOTES.length < 365 && `only ${ROOFUS_QUOTES.length} quotes so far (365 expected)` }, () => {
  assert.equal(new Set(dates(2027, 365).map((d) => quoteForDate(d).text)).size, 365);
});

// ---- voice preference ----
test("voice is on by default and the greeting carries the person's choice", async () => {
  const { store } = fakeStore();
  assert.equal((await loadGreeting(store, ann, MORNING)).voice, true);
  await setRoofusVoice(store, ann.id, false);
  assert.equal((await loadGreeting(store, ann, MORNING)).voice, false);
  assert.equal((await loadGreeting(store, bob, MORNING)).voice, true, "each person has their own setting");
  await setRoofusVoice(store, ann.id, true);
  assert.equal((await loadGreeting(store, ann, MORNING)).voice, true);
});

// ---- migration and the real store ----
test("migration 025 has a signature", () => {
  assert.deepEqual(SIGNATURES["025_roofus_greeting"].columns, ["users.roofus_greeted_on", "users.roofus_voice"]);
});

const adminUrl = process.env.TEST_DATABASE_URL;
const skip = adminUrl ? false : "TEST_DATABASE_URL is not set";

test("real database: closing is recorded once per day, per user, and the voice setting persists", { skip }, async () => {
  const name = `aacrm_test_${randomBytes(4).toString("hex")}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(adminUrl!);
  u.pathname = `/${name}`;
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  const g = globalThis as unknown as { __aaDb?: { $disconnect(): Promise<void> } };
  const prevUrl = process.env.DATABASE_URL, prevDb = g.__aaDb;
  try {
    await runMigrations(c, loadMigrations(new URL("../db", import.meta.url).pathname));
    const ids: string[] = [];
    for (const email of ["a@x.test", "b@x.test"]) {
      ids.push((await c.query(`INSERT INTO users (full_name, email, role) VALUES ('Test User', $1, 'estimator') RETURNING id`, [email])).rows[0].id);
    }
    const fresh = await c.query(`SELECT roofus_greeted_on, roofus_voice FROM users WHERE id = $1`, [ids[0]]);
    assert.equal(fresh.rows[0].roofus_greeted_on, null);
    assert.equal(fresh.rows[0].roofus_voice, true);

    process.env.DATABASE_URL = u.toString();
    delete g.__aaDb;
    const { prismaRoofusStore } = await import("../src/lib/roofus/prisma-store.ts");
    const store = prismaRoofusStore();

    assert.equal((await loadGreeting(store, { id: ids[0], fullName: "Test User" }, MORNING)).show, true);
    assert.equal(await markGreetingSeen(store, ids[0], MORNING), true);
    assert.equal(await markGreetingSeen(store, ids[0], MORNING), false, "second close changes nothing");
    assert.equal(await markGreetingSeen(store, ids[0], new Date("2026-12-03T14:00:00Z")), false, "older day never wins");
    assert.equal((await loadGreeting(store, { id: ids[0], fullName: "Test User" }, MORNING)).show, false);
    assert.equal((await loadGreeting(store, { id: ids[1], fullName: "Test User" }, MORNING)).show, true, "another user is unaffected");
    assert.equal((await loadGreeting(store, { id: ids[0], fullName: "Test User" }, new Date("2026-12-05T14:00:00Z"))).show, true, "next day");
    assert.equal((await c.query(`SELECT roofus_greeted_on::text AS d FROM users WHERE id = $1`, [ids[0]])).rows[0].d, "2026-12-04");

    // Two taps at once still change the row exactly once.
    const both = await Promise.all([markGreetingSeen(store, ids[1], MORNING), markGreetingSeen(store, ids[1], MORNING)]);
    assert.deepEqual(both.slice().sort(), [false, true]);

    await setRoofusVoice(store, ids[0], false);
    assert.equal((await loadGreeting(store, { id: ids[0], fullName: "Test User" }, MORNING)).voice, false);
    assert.equal((await loadGreeting(store, { id: ids[1], fullName: "Test User" }, MORNING)).voice, true);
  } finally {
    await g.__aaDb?.$disconnect();
    g.__aaDb = prevDb as never;
    if (prevUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevUrl;
    await c.end();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
});

// ---- voice choice ----
import { pickVoice, speechLang } from "../src/lib/roofus/voice.ts";

const V = (name: string, lang: string) => ({ name, lang });

test("voice: en-AU is preferred over en-US", () => {
  const r = pickVoice([V("Samantha", "en-US"), V("Karen", "en-AU")], "en");
  assert.equal(r.lang, "en-AU");
  assert.equal(r.voice?.name, "Karen");
});

test("voice: a male-sounding en-AU voice is preferred, Android-style en_AU tags work", () => {
  const r = pickVoice([V("Karen", "en-AU"), V("Google English (Australia) Male", "en_AU"), V("Lee", "en-AU")], "en");
  assert.equal(r.voice?.name, "Google English (Australia) Male");
  assert.equal(pickVoice([V("Karen", "en-AU"), V("Lee", "en-AU")], "en").voice?.name, "Lee");
  assert.equal(pickVoice([V("Karen", "en-AU"), V("Catherine", "en-AU")], "en").voice?.name, "Karen");
});

test("voice: with no en-AU voice it falls back to en-US, then to the default voice", () => {
  const us = pickVoice([V("Alex", "en-GB"), V("Samantha", "en-US")], "en");
  assert.deepEqual([us.lang, us.voice?.name], ["en-US", "Samantha"]);
  const none = pickVoice([], "en");
  assert.deepEqual([none.lang, none.voice], ["en-US", null]);
});

test("voice: Russian stays ru-RU and never uses an Australian voice", () => {
  const r = pickVoice([V("Karen", "en-AU"), V("Milena", "ru-RU")], "ru");
  assert.deepEqual([r.lang, r.voice?.name], ["ru-RU", "Milena"]);
  assert.equal(pickVoice([V("Karen", "en-AU")], "ru").voice, null);
  assert.equal(speechLang("ru"), "ru-RU");
  assert.equal(speechLang("en"), "en-AU");
  assert.equal(speechLang(undefined), "en-AU");
});

// ---- good morning / afternoon / evening, by company time ----
import { companyHour, dayPart } from "../src/lib/roofus/greeting.ts";
import { crewStrings } from "../src/i18n/crew.ts";
import { ru as ruStrings } from "../src/i18n/ru.ts";
import { readFileSync } from "node:fs";

const titleAt = (iso: string, lang?: string | null) => greetingFor({ fullName: "Ann Smith", now: new Date(iso), seenOn: null, voice: true, lang }).title;

test("greeting by company time, winter (CST = UTC-6): boundaries 11:59, 12:00, 4:59 PM, 5:00 PM", () => {
  assert.equal(titleAt("2026-12-04T17:59:00Z"), "Good morning, Ann!");     // 11:59 AM
  assert.equal(titleAt("2026-12-04T18:00:00Z"), "Good afternoon, Ann!");   // 12:00 PM
  assert.equal(titleAt("2026-12-04T22:59:00Z"), "Good afternoon, Ann!");   // 4:59 PM
  assert.equal(titleAt("2026-12-04T23:00:00Z"), "Good evening, Ann!");     // 5:00 PM
});

test("greeting by company time, summer (CDT = UTC-5): the same boundaries", () => {
  assert.equal(titleAt("2026-07-04T16:59:00Z"), "Good morning, Ann!");
  assert.equal(titleAt("2026-07-04T17:00:00Z"), "Good afternoon, Ann!");
  assert.equal(titleAt("2026-07-04T21:59:00Z"), "Good afternoon, Ann!");
  assert.equal(titleAt("2026-07-04T22:00:00Z"), "Good evening, Ann!");
});

test("the early hours and midnight are morning/evening in company time, whatever UTC says", () => {
  assert.equal(dayPart(new Date("2026-12-04T06:00:00Z")), "morning");   // 12:00 AM Central (hour 0, not 24)
  assert.equal(companyHour(new Date("2026-12-04T06:00:00Z")), 0);
  assert.equal(dayPart(new Date("2026-12-04T05:59:00Z")), "evening");   // 11:59 PM Central the day before
  assert.equal(dayPart(new Date("2026-12-04T13:00:00Z")), "morning");   // 7 AM Central, already afternoon in UTC+
  assert.equal(companyHour(new Date("2026-12-04T23:00:00Z")), 17);
});

test("daylight-saving change days keep the boundaries in company time", () => {
  assert.equal(dayPart(new Date("2026-03-08T16:59:00Z")), "morning");    // 11:59 AM CDT after spring forward
  assert.equal(dayPart(new Date("2026-03-08T17:00:00Z")), "afternoon");  // noon CDT
  assert.equal(dayPart(new Date("2026-11-01T17:59:00Z")), "morning");    // 11:59 AM CST after fall back
  assert.equal(dayPart(new Date("2026-11-01T18:00:00Z")), "afternoon");
});

test("the spoken greeting starts with the same time-of-day greeting as the card title", () => {
  for (const iso of ["2026-12-04T17:59:00Z", "2026-12-04T18:00:00Z", "2026-12-04T23:00:00Z"]) {
    const g = greetingFor({ fullName: "Ann Smith", now: new Date(iso), seenOn: null, voice: true });
    assert.ok(g.speech.startsWith(g.title), g.speech);
  }
});

test("crew leaders who chose Russian get the Russian greetings; everyone else English", () => {
  assert.equal(titleAt("2026-12-04T17:59:00Z", "ru"), "Доброе утро, Ann!");
  assert.equal(titleAt("2026-12-04T18:00:00Z", "ru"), "Добрый день, Ann!");
  assert.equal(titleAt("2026-12-04T23:00:00Z", "ru"), "Добрый вечер, Ann!");
  assert.equal(titleAt("2026-12-04T23:00:00Z", "en"), "Good evening, Ann!");
  assert.equal(titleAt("2026-12-04T23:00:00Z", null), "Good evening, Ann!");
  const s = crewStrings("ru").roofus;
  assert.equal(s.imageAlt, crewStrings("en").roofus.imageAlt, "untranslated Roofus strings fall back to English");
  assert.ok(ruStrings.roofus.goodAfternoon("X").includes("X"));
  assert.match(readFileSync("src/i18n/ru.ts", "utf8"), /NEW \(Dec 2026\): Roofus greeting by time of day; needs native-speaker review/);
});
