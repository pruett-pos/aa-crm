// Appointment slots for the CSR booking screen. There is no estimator-hours data yet, so an "open slot" is derived:
// fixed company hours (Central time) and an estimator is free unless they already have an appointment that overlaps.
// All the constants are here so changing the hours is a one-line edit.
import { COMPANY_TZ, localDate } from "../commission/periods.ts";
import type { Market } from "./routing.ts";

export const SLOT_MINUTES = 90;
/** Slot starts as minutes after midnight, Central: 8:00, 9:30, 11:00, 12:30, 2:00, 3:30 (the last one ends at 5:00). */
export const SLOT_START_MINUTES = [480, 570, 660, 750, 840, 930] as const;
/** Monday to Saturday. Sunday is closed. */
export const SUNDAY = 0;

export type Booking = { estimatorId: string; at: Date };
export type SlotEstimator = { id: string; fullName: string; market: Market | null };
export type SlotChoice = { id: string; fullName: string; tag: "previous" | "market" | "other"; dayLoad: number };
export type Slot = { startsAt: Date; estimators: SlotChoice[] };
export type SlotDay = { date: string; slots: Slot[] };

const MIN = 60_000;
const DAY_MS = 86_400_000;

/** How far the company clock is ahead of UTC at a moment (negative for Central). */
function offsetMs(at: Date): number {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: COMPANY_TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at);
  const g = (t: string) => Number(p.find((x) => x.type === t)?.value);
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - Math.floor(at.getTime() / 1000) * 1000;
}

/** The moment a company-time wall clock reading happens ("2026-12-07", 570 = 9:30am). */
export function centralInstant(date: string, minutes: number): Date {
  const [y, m, d] = date.split("-").map(Number);
  const naive = Date.UTC(y, m - 1, d) + minutes * MIN;
  const first = naive - offsetMs(new Date(naive));
  return new Date(naive - offsetMs(new Date(first)));
}

/** Minutes after midnight, company time. */
export function centralMinutes(at: Date): number {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: COMPANY_TZ, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  return Number(p.find((x) => x.type === "hour")?.value) * 60 + Number(p.find((x) => x.type === "minute")?.value);
}

const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** The Monday of the week a company-time date falls in. */
export function mondayOf(date: string): string {
  return addDays(date, -((weekday(date) + 6) % 7));
}
export const addWeeks = (monday: string, n: number) => addDays(monday, n * 7);

/** True when this moment is exactly one of the offered slot starts (right day, right time, not a Sunday). */
export function isValidSlotStart(at: Date): boolean {
  if (Number.isNaN(at.getTime()) || at.getTime() % MIN !== 0) return false;
  if (weekday(localDate(at)) === SUNDAY) return false;
  return (SLOT_START_MINUTES as readonly number[]).includes(centralMinutes(at));
}

/** An estimator is busy when one of their appointments overlaps the 90 minutes starting at `startsAt`. */
export function isSlotFree(booked: readonly Booking[], estimatorId: string, startsAt: Date): boolean {
  const t = startsAt.getTime();
  return !booked.some((b) => b.estimatorId === estimatorId && Math.abs(b.at.getTime() - t) < SLOT_MINUTES * MIN);
}

export type WeekInput = {
  /** Any date in the week, "YYYY-MM-DD" company time; the grid is that week's Monday to Saturday. */
  week: string;
  estimators: readonly SlotEstimator[];
  booked: readonly Booking[];
  now: Date;
  /** Show only estimators in this market. Null shows everyone. */
  filterMarket: Market | null;
  /** The property's market, used to list local estimators first when not filtering. */
  preferMarket: Market | null;
  /** The customer's previous estimator, listed first and tagged. */
  previousEstimatorId: string | null;
};

const rank = (tag: SlotChoice["tag"]) => (tag === "previous" ? 0 : tag === "market" ? 1 : 2);

/**
 * The week's open slots. Each slot lists the estimators free then: the customer's previous estimator first, then estimators
 * in the market, then the rest; ties go to whoever has the lighter day, then by name. Slots in the past have nobody.
 */
export function weekSlots(i: WeekInput): SlotDay[] {
  const monday = mondayOf(i.week);
  const pool = i.filterMarket ? i.estimators.filter((e) => e.market === i.filterMarket) : [...i.estimators];
  const market = i.filterMarket ?? i.preferMarket;
  const days: SlotDay[] = [];
  for (let d = 0; d < 6; d++) {
    const date = addDays(monday, d);
    const load = new Map<string, number>();
    for (const b of i.booked) if (localDate(b.at) === date) load.set(b.estimatorId, (load.get(b.estimatorId) ?? 0) + 1);
    const slots = SLOT_START_MINUTES.map((m): Slot => {
      const startsAt = centralInstant(date, m);
      if (startsAt.getTime() <= i.now.getTime()) return { startsAt, estimators: [] };
      const estimators = pool
        .filter((e) => isSlotFree(i.booked, e.id, startsAt))
        .map((e): SlotChoice => ({
          id: e.id, fullName: e.fullName, dayLoad: load.get(e.id) ?? 0,
          tag: e.id === i.previousEstimatorId ? "previous" : market && e.market === market ? "market" : "other",
        }))
        .sort((a, b) => rank(a.tag) - rank(b.tag) || a.dayLoad - b.dayLoad || a.fullName.localeCompare(b.fullName));
      return { startsAt, estimators };
    });
    days.push({ date, slots });
  }
  return days;
}

/** The earliest slot in the grid with someone free, and who to offer first. */
export function soonest(days: readonly SlotDay[]): { startsAt: Date; estimator: SlotChoice } | null {
  for (const d of days) for (const s of d.slots) if (s.estimators[0]) return { startsAt: s.startsAt, estimator: s.estimators[0] };
  return null;
}
