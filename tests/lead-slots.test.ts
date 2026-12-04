import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SLOT_MINUTES, SLOT_START_MINUTES, addWeeks, centralInstant, isSlotFree, isValidSlotStart, mondayOf, soonest, weekSlots,
  type Booking, type SlotEstimator,
} from "../src/lib/leads/slots.ts";

const est: SlotEstimator[] = [
  { id: "wp1", fullName: "Alex WP", market: "west_plains" },
  { id: "wp2", fullName: "Blake WP", market: "west_plains" },
  { id: "sg1", fullName: "Casey SG", market: "springfield" },
  { id: "none", fullName: "Drew Nomarket", market: null },
];
const base = { estimators: est, booked: [] as Booking[], filterMarket: null, preferMarket: null, previousEstimatorId: null };
// Monday 2026-12-07 is the week under test (CST, UTC-6). "now" is the Friday before, so every slot is in the future.
const week = "2026-12-07";
const early = new Date("2026-12-04T15:00:00Z");
const at = (date: string, hhmm: string) => centralInstant(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)));
const ids = (day: number, slot: number, r = weekSlots({ ...base, week, now: early })) => r[day].slots[slot].estimators.map((e) => e.id);

test("grid: Monday to Saturday, six 90-minute starts a day (8:00 to 3:30), no Sunday", () => {
  const days = weekSlots({ ...base, week: "2026-12-09", now: early }); // any day in the week works
  assert.deepEqual(days.map((d) => d.date), ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"]);
  assert.equal(days[0].slots.length, SLOT_START_MINUTES.length);
  assert.deepEqual(days[0].slots.map((s) => s.startsAt.toISOString()), [
    "2026-12-07T14:00:00.000Z", "2026-12-07T15:30:00.000Z", "2026-12-07T17:00:00.000Z",
    "2026-12-07T18:30:00.000Z", "2026-12-07T20:00:00.000Z", "2026-12-07T21:30:00.000Z",
  ]);
  assert.equal(SLOT_MINUTES, 90);
});

test("Central time holds across the March daylight saving change (8am is 14:00Z before, 13:00Z after)", () => {
  assert.equal(centralInstant("2026-03-06", 480).toISOString(), "2026-03-06T14:00:00.000Z");
  assert.equal(centralInstant("2026-03-09", 480).toISOString(), "2026-03-09T13:00:00.000Z");
  assert.equal(centralInstant("2026-11-02", 480).toISOString(), "2026-11-02T14:00:00.000Z");
});

test("weeks start on Monday, including when asked from a Sunday", () => {
  assert.equal(mondayOf("2026-12-13"), "2026-12-07"); // Sunday
  assert.equal(mondayOf("2026-12-07"), "2026-12-07");
  assert.equal(addWeeks("2026-12-28", 1), "2027-01-04");
  assert.equal(addWeeks("2026-12-07", -1), "2026-11-30");
});

test("valid slot starts: only the offered times, never Sunday, never mid-slot", () => {
  assert.equal(isValidSlotStart(at("2026-12-07", "09:30")), true);
  assert.equal(isValidSlotStart(at("2026-12-07", "15:30")), true);
  assert.equal(isValidSlotStart(at("2026-12-07", "10:00")), false);
  assert.equal(isValidSlotStart(at("2026-12-07", "17:00")), false);
  assert.equal(isValidSlotStart(at("2026-12-13", "09:30")), false); // Sunday
  assert.equal(isValidSlotStart(new Date("2026-12-07T15:30:30Z")), false);
  assert.equal(isValidSlotStart(new Date("nope")), false);
});

test("a free estimator is offered; one with an overlapping appointment is not (90 minutes either side, edges free)", () => {
  const booked: Booking[] = [{ estimatorId: "wp1", at: at("2026-12-07", "11:00") }];
  const free = (h: string) => isSlotFree(booked, "wp1", at("2026-12-07", h));
  assert.equal(free("11:00"), false);
  assert.equal(free("09:30"), true);   // ends exactly when the 11:00 starts
  assert.equal(free("12:30"), true);   // starts exactly when the 11:00 ends
  assert.equal(free("10:30"), false);  // odd times overlap, so older free-form bookings still block
  assert.equal(isSlotFree(booked, "wp2", at("2026-12-07", "11:00")), true);
  const days = weekSlots({ ...base, week, now: early, booked });
  assert.equal(ids(0, 2, days).includes("wp1"), false);
  assert.equal(ids(0, 1, days).includes("wp1"), true);
  assert.equal(ids(1, 2, days).includes("wp1"), true, "other days are untouched");
});

test("slots in the past have nobody; the current moment is already past", () => {
  const now = at("2026-12-07", "11:00");
  const days = weekSlots({ ...base, week, now });
  assert.deepEqual(days[0].slots.slice(0, 3).map((s) => s.estimators.length), [0, 0, 0]); // 8:00, 9:30, and 11:00 itself
  assert.ok(days[0].slots[3].estimators.length > 0);
  assert.ok(days[1].slots[0].estimators.length > 0);
  const lastWeek = weekSlots({ ...base, week: "2026-11-30", now });
  assert.ok(lastWeek.every((d) => d.slots.every((s) => s.estimators.length === 0)));
});

test("order: previous estimator, then the market's estimators, then the rest; ties by lighter day, then name", () => {
  const r = weekSlots({ ...base, week, now: early, preferMarket: "west_plains", previousEstimatorId: "sg1" });
  assert.deepEqual(r[0].slots[0].estimators.map((e) => [e.id, e.tag]), [["sg1", "previous"], ["wp1", "market"], ["wp2", "market"], ["none", "other"]]);
  // wp1 already has two appointments Monday, so wp2 comes first that day
  const booked: Booking[] = [{ estimatorId: "wp1", at: at("2026-12-07", "08:00") }, { estimatorId: "wp1", at: at("2026-12-07", "15:30") }];
  const busy = weekSlots({ ...base, week, now: early, booked, preferMarket: "west_plains" });
  assert.deepEqual(ids(0, 2, busy).slice(0, 2), ["wp2", "wp1"]);
  assert.deepEqual(ids(1, 2, busy).slice(0, 2), ["wp1", "wp2"], "Tuesday is even again: by name");
});

test("market filter shows only that market's estimators and puts them first", () => {
  const r = weekSlots({ ...base, week, now: early, filterMarket: "springfield" });
  assert.deepEqual(r[0].slots[0].estimators.map((e) => [e.id, e.tag]), [["sg1", "market"]]);
  assert.deepEqual(ids(0, 0, weekSlots({ ...base, week, now: early, filterMarket: "nw_arkansas" })), []);
});

test("the previous estimator is hidden by a market filter they are not in (the CSR chose the filter)", () => {
  const r = weekSlots({ ...base, week, now: early, filterMarket: "west_plains", previousEstimatorId: "sg1" });
  assert.equal(r[0].slots[0].estimators.some((e) => e.id === "sg1"), false);
});

test("soonest: the earliest slot with someone free, and who is offered first", () => {
  const booked: Booking[] = est.map((e) => ({ estimatorId: e.id, at: at("2026-12-07", "08:00") }));
  const s = soonest(weekSlots({ ...base, week, now: early, booked, preferMarket: "springfield" }));
  assert.equal(s?.startsAt.toISOString(), "2026-12-07T15:30:00.000Z");
  assert.equal(s?.estimator.id, "sg1");
  assert.equal(soonest(weekSlots({ ...base, week: "2026-11-30", now: at("2026-12-12", "17:00") })), null);
});

test("an estimator booked in the evening of the same UTC day is counted against the right Central day", () => {
  // 11:00pm Central Monday is already Tuesday in UTC; it must count toward Monday's load, not Tuesday's.
  const booked: Booking[] = [{ estimatorId: "wp1", at: new Date("2026-12-08T05:00:00Z") }];
  const r = weekSlots({ ...base, week, now: early, booked, preferMarket: "west_plains" });
  assert.equal(r[0].slots[0].estimators.find((e) => e.id === "wp1")?.dayLoad, 1);
  assert.equal(r[1].slots[0].estimators.find((e) => e.id === "wp1")?.dayLoad, 0);
});
