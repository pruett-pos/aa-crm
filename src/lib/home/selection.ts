// What each role's home screen shows, as pure functions over plain rows. The queries live in prisma-store.ts; the rules
// for "which of these needs attention" live here so they can be tested without a database.
// Money rules are rules.ts (deposit, balance); "what is the next step" is nextStep() from the job overview.
import { balanceDueCents, depositDueCents, depositRequiredCents, addDays, type Division } from "../rules.ts";
import type { Role } from "../auth/roles.ts";
import { localDate } from "../commission/periods.ts";
import { nextStep, type NextStep } from "../jobs/next-step.ts";
import type { JobOverviewData } from "../jobs/types.ts";
import { en } from "../../i18n/en.ts";
import type { ReceiptReminder } from "../costs/review-reminders.ts";
import type {
  AppointmentRow, AttentionData, CrewTradeRow, JobRef, JobType, OpenJobRow, PmCandidateRow, WonRow,
} from "./types.ts";

// ---- The numbers the brief names, in one place.
export const CONTRACT_UNSIGNED_DAYS = 2;
export const INVOICE_PAST_DUE_DAYS = 30;
export const STALE_JOB_DAYS = 14;
export const MAX_ITEMS_PER_GROUP = 8;
export const MAX_OPEN_JOBS = 25;

const DAY_MS = 86_400_000;
const CLOSED_STAGES = ["paid_in_full", "lost", "cancelled_after_approval"];

/** Whole days between two moments (rounded down). */
export const ageDays = (at: Date, now: Date) => Math.floor((now.getTime() - at.getTime()) / DAY_MS);
/** Whole calendar days from one company-time date to another. */
const dateDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

// ---------- Needs attention ----------
export const GROUP_KEYS = [
  "contractsUnsigned", "depositsDue", "invoicesPastDue", "depreciation", "syncErrors", "staleJobs", "reviewQueue", "waitingOnYou",
  "materialListsOverdue", "receiptsToReview", "receiptsOverdue",
] as const;
export type GroupKey = (typeof GROUP_KEYS)[number];

/** Which groups each role gets, in order. Follows who may see money (admin, accounting) and which jobs (PM: their divisions). */
export const GROUPS_BY_ROLE: Record<Role, readonly GroupKey[]> = {
  admin: ["materialListsOverdue", "receiptsOverdue", "contractsUnsigned", "depositsDue", "invoicesPastDue", "depreciation", "syncErrors", "staleJobs", "reviewQueue"],
  accounting: ["depositsDue", "invoicesPastDue", "depreciation", "staleJobs"],
  production_manager: ["waitingOnYou", "receiptsToReview", "materialListsOverdue", "staleJobs"],
  csr: [], estimator: [], crew_leader: [],
};

export type AttentionItem = {
  key: string;
  jobId: string | null;
  jobNumber: number | null;
  href: string;
  title: string;
  subtitle: string | null;
  note: string;
  stage: string | null;
  /** Shown amber: has waited too long. */
  flagged?: boolean;
  /** Filled in by attachNextSteps. */
  nextStep?: NextStep | null;
};
export type AttentionGroup = {
  key: GroupKey; title: string; empty: string;
  /** The true number, even when only the first few items are listed. */
  count: number; items: AttentionItem[]; hiddenCount: number;
};

const jobItem = (r: JobRef, note: string, key: string, showCustomer = true): AttentionItem => ({
  key: `${key}:${r.jobId}`, jobId: r.jobId, jobNumber: r.jobNumber, href: `/jobs/${r.jobId}`,
  title: `${en.jobs.number} ${r.jobNumber}`, subtitle: showCustomer && r.customerName ? `${r.customerName} · ${r.address}` : r.address, note, stage: r.stage,
});

function pack(key: GroupKey, entries: { sortAt: number; item: AttentionItem }[]): AttentionGroup {
  const sorted = [...entries].sort((a, b) => a.sortAt - b.sortAt || (a.item.jobNumber ?? 0) - (b.item.jobNumber ?? 0));
  const items = sorted.slice(0, MAX_ITEMS_PER_GROUP).map((e) => e.item);
  return { key, title: en.home.groups[key].title, empty: en.home.groups[key].empty, count: sorted.length, items, hiddenCount: sorted.length - items.length };
}

export type AttentionContext = { role: Role; userId: string };

/** The "Needs attention" groups for this role. Empty groups are kept so the screen can say what will show up there. */
export function selectNeedsAttention(ctx: AttentionContext, data: AttentionData, now: Date): AttentionGroup[] {
  const today = localDate(now);
  const build: Record<GroupKey, () => AttentionGroup> = {
    contractsUnsigned: () => pack("contractsUnsigned", (data.contractDrafts ?? [])
      .filter((r) => !CLOSED_STAGES.includes(r.stage) && now.getTime() - r.draftCreatedAt.getTime() > CONTRACT_UNSIGNED_DAYS * DAY_MS)
      .map((r) => ({ sortAt: r.draftCreatedAt.getTime(), item: jobItem(r, en.home.notes.contractUnsigned(ageDays(r.draftCreatedAt, now)), "contract") }))),

    depositsDue: () => pack("depositsDue", (data.deposits ?? []).flatMap((r) => {
      if (r.stage !== "contract_signed" || r.contractCents === null) return [];
      const due = depositDueCents(depositRequiredCents(r.contractCents, r.hasSpecialOrder), r.depositPaidCents);
      if (due <= 0) return [];
      return [{ sortAt: r.since.getTime(), item: jobItem(r, en.home.notes.depositDue(money(due), ageDays(r.since, now)), "deposit") }];
    })),

    invoicesPastDue: () => pack("invoicesPastDue", (data.invoices ?? []).flatMap((r) => {
      const late = dateDiff(r.dueOn, today);
      const owed = balanceDueCents(r.contractCents, r.collectedCents);
      if (late <= INVOICE_PAST_DUE_DAYS || owed <= 0 || CLOSED_STAGES.includes(r.stage)) return [];
      return [{ sortAt: Date.parse(`${r.dueOn}T00:00:00Z`), item: jobItem(r, en.home.notes.invoicePastDue(r.invoiceNumber, money(owed), late), "invoice") }];
    })),

    // Oldest first: the check that has been out the longest.
    depreciation: () => pack("depreciation", (data.depreciation ?? []).filter((r) => r.stage === "depreciation_pending")
      .map((r) => ({ sortAt: r.since.getTime(), item: jobItem(r, en.home.notes.depreciation(ageDays(r.since, now)), "depr") }))),

    syncErrors: () => {
      const entries: { sortAt: number; item: AttentionItem }[] = [];
      const run = data.pruett;
      if (run && run.status === "error") {
        entries.push({ sortAt: 0, item: { key: "pruett", jobId: null, jobNumber: null, href: "/settings/products", title: en.home.notes.pruettFailedTitle, subtitle: run.error ? run.error.slice(0, 140) : null, note: en.home.notes.pruettFailed(ageDays(run.startedAt, now)), stage: null } });
      }
      for (const r of data.companycamErrors ?? []) {
        entries.push({ sortAt: 1 + r.jobNumber, item: jobItem(r, en.home.notes.companycamFailed(r.error ?? ""), "cc") });
      }
      for (const r of data.hoverErrors ?? []) {
        entries.push({ sortAt: 1000 + r.jobNumber, item: jobItem(r, en.home.notes.hoverFailed(r.error ?? ""), "hover") });
      }
      return pack("syncErrors", entries);
    },

    staleJobs: () => pack("staleJobs", (data.activity ?? [])
      .filter((r) => !CLOSED_STAGES.includes(r.stage) && now.getTime() - r.lastActivityAt.getTime() > STALE_JOB_DAYS * DAY_MS)
      .map((r) => ({ sortAt: r.lastActivityAt.getTime(), item: jobItem(r, en.home.notes.stale(ageDays(r.lastActivityAt, now)), "stale") }))),

    reviewQueue: () => {
      const n = data.reviewQueueCount ?? 0;
      return { key: "reviewQueue", title: en.home.groups.reviewQueue.title, empty: en.home.groups.reviewQueue.empty, count: n, hiddenCount: 0,
        items: n > 0 ? [{ key: "review", jobId: null, jobNumber: null, href: "/leads/review", title: en.home.notes.reviewQueue(n), subtitle: null, note: en.home.notes.reviewQueueHint, stage: null }] : [] };
    },

    waitingOnYou: () => pack("waitingOnYou", (data.pmWaiting ?? [])
      .map((r) => ({ sortAt: r.since.getTime(), item: jobItem(r, en.home.notes.waitingSince(ageDays(r.since, now)), "wait") }))),

    // Already narrowed to 4+ days and (for a PM) their trades by homeReminders() in production/material-reminders.ts.
    materialListsOverdue: () => pack("materialListsOverdue", (data.materialListsOverdue ?? []).map((r) => ({
      sortAt: r.signedAt.getTime(),
      item: { ...jobItem({ ...r, stage: "", jobType: "retail" }, en.home.notes.materialListOverdue(r.itemsLeft, r.daysOpen), "matlist"), href: r.href, stage: null },
    }))),

    // Already narrowed to what this person may review by homeReceipts() in costs/review-reminders.ts.
    receiptsToReview: () => pack("receiptsToReview", (data.receiptsToReview ?? []).map(receiptEntry)),
    receiptsOverdue: () => pack("receiptsOverdue", (data.receiptsOverdue ?? []).map(receiptEntry)),
  };
  return GROUPS_BY_ROLE[ctx.role].map((k) => build[k]());
}

function receiptEntry(r: ReceiptReminder): { sortAt: number; item: AttentionItem } {
  return {
    sortAt: r.createdAt.getTime(),
    item: {
      key: `receipt:${r.id}`, jobId: null, jobNumber: null, href: r.href, title: `${r.supplierName} ${r.invoiceNumber}`, subtitle: null,
      note: en.receipts.homeNote(r.supplierName, money(r.totalCents), r.daysWaiting), stage: null, flagged: r.overdue,
    },
  };
}

/** Of the jobs in PM-relevant stages, the ones whose next step is something this Production Manager can do right now. */
export function filterWaitingOnPm(
  rows: PmCandidateRow[], facts: Map<string, JobOverviewData>, user: { id: string; role: Role }, pmDivisions: readonly Division[],
): PmCandidateRow[] {
  return rows.filter((r) => {
    const f = facts.get(r.jobId);
    if (!f) return false;
    const step = nextStep({ stage: f.stage, user, facts: f, pmDivisions });
    return !!step && step.canAct && step.ownedBy === "production_manager";
  });
}

/** Add each listed job's Next step (the same function the job overview uses). */
export function attachNextSteps(
  groups: AttentionGroup[], user: { id: string; role: Role }, facts: Map<string, JobOverviewData>, pmDivisions: readonly Division[],
): AttentionGroup[] {
  return groups.map((g) => ({
    ...g,
    items: g.items.map((i) => {
      const f = i.jobId ? facts.get(i.jobId) : undefined;
      return f ? { ...i, nextStep: nextStep({ stage: f.stage, user, facts: f, pmDivisions }) } : i;
    }),
  }));
}

/** Job ids that will be listed, for loading their facts. */
export const listedJobIds = (groups: AttentionGroup[]): string[] => [...new Set(groups.flatMap((g) => g.items.map((i) => i.jobId).filter((x): x is string => !!x)))];

// ---------- Estimator and CSR: appointments ----------
export const APPOINTMENT_TYPE: Record<JobType, "free_inspection" | "insurance_inspection" | "condition_report"> = {
  retail: "free_inspection", insurance: "insurance_inspection", condition_report: "condition_report",
};

/** Appointments that fall on today's date in company time, in time order. */
export function todaysAppointments(rows: AppointmentRow[], now: Date): (AppointmentRow & { type: (typeof APPOINTMENT_TYPE)[JobType]; timeLabel: string })[] {
  const today = localDate(now);
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });
  return rows
    .filter((r) => localDate(r.appointmentAt) === today && !CLOSED_STAGES.includes(r.stage))
    .sort((a, b) => a.appointmentAt.getTime() - b.appointmentAt.getTime() || a.jobNumber - b.jobNumber)
    .map((r) => ({ ...r, type: APPOINTMENT_TYPE[r.jobType], timeLabel: fmt.format(r.appointmentAt) }));
}

// ---------- Estimator: open jobs and results ----------
/** Open jobs, newest first, capped. Closed jobs are excluded. */
export function openJobsFor(rows: OpenJobRow[]): { jobs: OpenJobRow[]; total: number } {
  const open = rows.filter((r) => !CLOSED_STAGES.includes(r.stage)).sort((a, b) => b.jobNumber - a.jobNumber);
  return { jobs: open.slice(0, MAX_OPEN_JOBS), total: open.length };
}

/** Contract totals won in the current company-time month. */
export function soldThisMonth(rows: WonRow[], now: Date): number {
  const month = localDate(now).slice(0, 7);
  return rows.filter((r) => localDate(r.wonAt).slice(0, 7) === month).reduce((s, r) => s + r.contractCents, 0);
}

/** Goal progress in basis points, capped at 100%. Null when no goal is set. */
export function goalProgress(soldCents: number, goalCents: number | null): { pctBps: number; reached: boolean } | null {
  if (goalCents === null || goalCents <= 0) return null;
  return { pctBps: Math.max(0, Math.min(10_000, Math.round((soldCents * 10_000) / goalCents))), reached: soldCents >= goalCents };
}

// ---------- Crew leader ----------
export type CrewDay = CrewTradeRow & { late: boolean };

/** Confirmed trades assigned to a crew leader: today (including work in progress and any that slipped past their date), then the rest of this week (Mon-Sun, company time). */
export function crewDays(rows: CrewTradeRow[], now: Date): { today: CrewDay[]; thisWeek: CrewDay[] } {
  const today = localDate(now);
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay() || 7; // Monday 1 .. Sunday 7
  const weekEnd = addDays(today, 7 - dow);
  const live = rows.filter((r) => r.status === "scheduled" || r.status === "in_production");
  const byDate = (a: CrewTradeRow, b: CrewTradeRow) => (a.installDate ?? "9999").localeCompare(b.installDate ?? "9999") || a.jobNumber - b.jobNumber;
  const todayRows = live
    .filter((r) => r.status === "in_production" || (r.installDate !== null && r.installDate <= today))
    .sort(byDate).map((r) => ({ ...r, late: r.status === "scheduled" && r.installDate !== null && r.installDate < today }));
  const week = live
    .filter((r) => r.status === "scheduled" && r.installDate !== null && r.installDate > today && r.installDate <= weekEnd)
    .sort(byDate).map((r) => ({ ...r, late: false }));
  return { today: todayRows, thisWeek: week };
}

