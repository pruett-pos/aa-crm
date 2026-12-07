// Material list reminders, inside the CRM only (decided by AL: no email or text). Until a signed job's material list is
// complete (every "any color" line has its color SKU picked, or an admin overrode the trade), the estimator is reminded
// on their home screen, on the job page, in the jobs list, with a badge in the nav and in Roofus's greeting. After
// AMBER_AFTER_DAYS it turns amber; after ESCALATE_AFTER_DAYS it also shows on the admin's and the trade PM's home screen.
// Pure: the rows come from WorkOrderStore.openMaterialLists().
import type { Role } from "../auth/roles.ts";
import { localDate } from "../commission/periods.ts";
import type { Division } from "../rules.ts";
import type { OpenMaterialList } from "../workorders/types.ts";

export const AMBER_AFTER_DAYS = 2;
export const ESCALATE_AFTER_DAYS = 4;

export type ReminderLevel = "normal" | "amber" | "escalated";
export type MaterialReminder = OpenMaterialList & {
  /** Lines left to pick, over the trades this person is reminded of. */
  itemsLeft: number;
  /** Whole company-time days since the contract was signed. */
  daysOpen: number;
  level: ReminderLevel;
  href: string;
};

const DAY_MS = 86_400_000;

/** Whole company-time (America/Chicago) calendar days from signing to now. */
export function daysOpen(signedAt: Date, now: Date): number {
  return Math.max(0, Math.round((Date.parse(`${localDate(now)}T00:00:00Z`) - Date.parse(`${localDate(signedAt)}T00:00:00Z`)) / DAY_MS));
}

export function reminderLevel(signedAt: Date, now: Date): ReminderLevel {
  const d = daysOpen(signedAt, now);
  return d >= ESCALATE_AFTER_DAYS ? "escalated" : d >= AMBER_AFTER_DAYS ? "amber" : "normal";
}

export const materialListHref = (jobId: string) => `/jobs/${jobId}/production#material-list`;

function shape(r: OpenMaterialList, trades: OpenMaterialList["trades"], now: Date): MaterialReminder {
  return {
    ...r, trades, itemsLeft: trades.reduce((n, t) => n + t.missing, 0),
    daysOpen: daysOpen(r.signedAt, now), level: reminderLevel(r.signedAt, now), href: materialListHref(r.jobId),
  };
}

const oldestFirst = (a: MaterialReminder, b: MaterialReminder) => a.signedAt.getTime() - b.signedAt.getTime() || a.jobNumber - b.jobNumber;

/**
 * The open material lists this person should see on a job page or the jobs list: the job's own estimator and admin.
 * (The PM sees escalated ones only on their home screen, see homeReminders.)
 */
export function jobReminders(rows: readonly OpenMaterialList[], user: { id: string; role: Role }, now: Date): MaterialReminder[] {
  if (user.role === "admin") return rows.map((r) => shape(r, r.trades, now)).sort(oldestFirst);
  if (user.role === "estimator") return rows.filter((r) => r.estimatorId === user.id).map((r) => shape(r, r.trades, now)).sort(oldestFirst);
  return [];
}

/**
 * What the home screen shows. Estimator: every open list of theirs, any age (the "Material lists to complete" card).
 * Admin: only lists open ESCALATE_AFTER_DAYS or more. Production manager: those too, for the trades they manage only
 * (with only those trades' counts). Everyone else: nothing.
 */
export function homeReminders(
  rows: readonly OpenMaterialList[], user: { id: string; role: Role }, pmDivisions: readonly Division[], now: Date,
): MaterialReminder[] {
  switch (user.role) {
    case "estimator": return jobReminders(rows, user, now);
    case "admin": return jobReminders(rows, user, now).filter((r) => r.level === "escalated");
    case "production_manager":
      return rows.flatMap((r) => {
        const mine = r.trades.filter((t) => pmDivisions.includes(t.division));
        if (mine.length === 0) return [];
        const s = shape(r, mine, now);
        return s.level === "escalated" ? [s] : [];
      }).sort(oldestFirst);
    default: return [];
  }
}

/** The number on the estimator's nav badge: how many of their jobs have an open material list. Other roles: 0. */
export function badgeCount(rows: readonly OpenMaterialList[], user: { id: string; role: Role }): number {
  return user.role === "estimator" ? rows.filter((r) => r.estimatorId === user.id).length : 0;
}
