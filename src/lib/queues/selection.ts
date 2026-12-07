// The office work queues, as pure functions over plain rows. Queries are in prisma-store.ts.
// Rules stay where they live: the invoice gate and balances are rules.ts, "what is the next step" is nextStep().
import type { Role } from "../auth/roles.ts";
import { localDate } from "../commission/periods.ts";
import { ageDays } from "../home/selection.ts";
import type { JobRef } from "../home/types.ts";
import { nextStep, type NextStep } from "../jobs/next-step.ts";
import type { JobOverviewData } from "../jobs/types.ts";
import { balanceDueCents, invoiceGate, type Division } from "../rules.ts";
import { en } from "../../i18n/en.ts";
import type { QueueData } from "./types.ts";

export const QUEUE_ROLES = ["admin", "accounting"] as const satisfies readonly Role[];
export const QUEUE_KEYS = ["ready", "payments", "depreciation", "receipts", "sync"] as const;
export type QueueKey = (typeof QUEUE_KEYS)[number];
export const STALE_FOLLOWUP_DAYS = 14;
export const PAGE_SIZE = 50;

const DAY_MS = 86_400_000;
const dateDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const day = (d: Date) => d.toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" });
export const canSeeQueues = (role: Role) => (QUEUE_ROLES as readonly string[]).includes(role);
export const parseQueueKey = (v: unknown): QueueKey => ((QUEUE_KEYS as readonly string[]).includes(v as string) ? (v as QueueKey) : "ready");

export type QueueItem = {
  key: string;
  jobId: string | null;
  jobNumber: number | null;
  href: string;
  title: string;
  subtitle: string | null;
  note: string;
  /** A second line, e.g. the last follow-up. */
  detail?: string | null;
  stage: string | null;
  /** Highlighted: needs a person soon (stale follow-up, long wait). */
  flagged?: boolean;
  /** Offers a button on the row. Only set for things a button can actually do. */
  action?: { kind: "retryCompanyCam"; jobId: string } | { kind: "retryHover"; jobId: string } | { kind: "logFollowUp"; jobId: string };
  nextStep?: NextStep | null;
};
export type Queue = { key: QueueKey; title: string; empty: string; count: number; items: QueueItem[]; hiddenCount: number; note?: string };

const jobItem = (r: JobRef, key: string, note: string, extra: Partial<QueueItem> = {}): QueueItem => ({
  key: `${key}:${r.jobId}`, jobId: r.jobId, jobNumber: r.jobNumber, href: `/jobs/${r.jobId}`,
  title: `${en.jobs.number} ${r.jobNumber}`, subtitle: r.customerName ? `${r.customerName} · ${r.address}` : r.address, note, stage: r.stage, ...extra,
});

function pack(key: QueueKey, entries: { sortAt: number; item: QueueItem }[], page: number, extra: Partial<Queue> = {}): Queue {
  const sorted = [...entries].sort((a, b) => a.sortAt - b.sortAt || (a.item.jobNumber ?? 0) - (b.item.jobNumber ?? 0));
  const start = Math.max(0, page) * PAGE_SIZE;
  const items = sorted.slice(start, start + PAGE_SIZE).map((e) => e.item);
  return { key, title: en.queues.tabs[key].title, empty: en.queues.tabs[key].empty, count: sorted.length, items, hiddenCount: Math.max(0, sorted.length - start - items.length), ...extra };
}

/** All four queues. Pass `page` to window the one being shown; counts are always the true totals. */
export function selectQueues(data: QueueData, now: Date, page = 0): Queue[] {
  const today = localDate(now);
  return [
    // Closeout complete, not invoiced. The gate is invoiceGate (rules.ts), not a second copy of it.
    pack("ready", data.ready.flatMap((r) => {
      const gate = invoiceGate({
        stage: r.stage, contractSigned: r.contractSigned, hasLiveInvoice: r.hasLiveInvoice,
        items: Array.from({ length: r.itemsTotal }, (_, i) => ({ done: i < r.itemsDone })),
      });
      if (!gate.ok || r.stage !== "closeout_punchlist") return [];
      const note = r.completedAt && r.completedByName ? en.queues.notes.readyCrew(r.completedByName, day(r.completedAt)) : en.queues.notes.readyAllDone(r.itemsTotal);
      return [{ sortAt: (r.completedAt ?? r.since).getTime(), item: jobItem(r, "ready", note) }];
    }), page),

    // Issued invoices with money still owed, longest overdue first. Due on receipt, so the due date is the invoice date.
    pack("payments", data.owed.flatMap((r) => {
      const owed = balanceDueCents(r.contractCents, r.collectedCents);
      if (owed <= 0 || ["paid_in_full", "lost", "cancelled_after_approval"].includes(r.stage)) return [];
      const late = Math.max(0, dateDiff(r.dueOn, today));
      return [{ sortAt: Date.parse(`${r.dueOn}T00:00:00Z`), item: jobItem(r, "pay", en.queues.notes.owed(r.invoiceNumber, money(owed), late), { flagged: late > 30 }) }];
    }), page),

    // Longest wait first. A job with no follow-up for two weeks (or never) is flagged.
    pack("depreciation", data.depreciation.filter((r) => r.stage === "depreciation_pending").map((r) => {
      const waiting = ageDays(r.since, now);
      const last = r.lastFollowUp;
      const sinceTouch = ageDays(last?.at ?? r.since, now);
      return {
        sortAt: r.since.getTime(),
        item: jobItem(r, "depr", en.queues.notes.waiting(waiting), {
          detail: last ? en.queues.notes.lastFollowUp(day(last.at), last.byName ?? "", last.note) : en.queues.notes.noFollowUp,
          flagged: sinceTouch > STALE_FOLLOWUP_DAYS,
          action: { kind: "logFollowUp", jobId: r.jobId },
        }),
      };
    }), page),

    receiptsQueue(data, page),
    syncQueue(data, now, page),
  ];
}

// Bills that need accounting first (a live QuickBooks bill for a voided cost matters most), then receipts oldest first.
// A receipt waiting more than 3 days is flagged.
function receiptsQueue(data: QueueData, page: number): Queue {
  const entries: { sortAt: number; item: QueueItem }[] = [];
  for (const b of data.bills ?? []) {
    const voidNeeded = b.status === "void_needed";
    entries.push({
      sortAt: voidNeeded ? -2e15 : -1e15,
      item: {
        key: `bill:${b.receiptId}`, jobId: b.jobId, jobNumber: null, href: b.jobId ? `/jobs/${b.jobId}/costs` : "/receipts",
        title: voidNeeded ? en.receipts.billNeedsVoid(`${b.supplierName} ${b.invoiceNumber}`) : en.receipts.billFailed(`${b.supplierName} ${b.invoiceNumber}`),
        subtitle: null, note: voidNeeded ? en.receipts.billNeedsVoidNote(b.lastError) : en.receipts.billFailedNote(b.attempts, b.lastError), stage: null, flagged: true,
      },
    });
  }
  for (const r of data.receipts ?? []) {
    entries.push({
      sortAt: r.createdAt.getTime(),
      item: { key: `receipt:${r.id}`, jobId: null, jobNumber: null, href: r.href, title: en.receipts.queueReview(r.supplierName, r.invoiceNumber), subtitle: null, note: en.receipts.homeNote(r.supplierName, money(r.totalCents), r.daysWaiting), stage: null, flagged: r.overdue },
    });
  }
  return pack("receipts", entries, page);
}

function syncQueue(data: QueueData, now: Date, page: number): Queue {
  const entries: { sortAt: number; item: QueueItem }[] = [];
  // QuickBooks first: failed money records matter most. The sync itself is not built yet, so this is empty until it exists.
  for (const e of data.quickbooks) {
    entries.push({ sortAt: -e.at.getTime(), item: { key: `qbo:${e.id}`, jobId: null, jobNumber: null, href: "/queues?tab=sync", title: en.queues.notes.qboTitle, subtitle: e.error ? e.error.slice(0, 140) : null, note: en.queues.notes.qboFailed(day(e.at)), stage: null } });
  }
  if (data.pruett) {
    entries.push({ sortAt: 1, item: { key: "pruett", jobId: null, jobNumber: null, href: "/settings/products", title: en.home.notes.pruettFailedTitle, subtitle: data.pruett.error ? data.pruett.error.slice(0, 140) : null, note: en.home.notes.pruettFailed(ageDays(data.pruett.startedAt, now)), stage: null } });
  }
  for (const r of data.companycam) {
    entries.push({ sortAt: 2 + r.jobNumber, item: jobItem(r, "cc", en.home.notes.companycamFailed(r.error ?? ""), { action: { kind: "retryCompanyCam", jobId: r.jobId } }) });
  }
  for (const r of data.hover) {
    entries.push({ sortAt: 1000 + r.jobNumber, item: jobItem(r, "hover", en.home.notes.hoverFailed(r.error ?? ""), { action: { kind: "retryHover", jobId: r.jobId } }) });
  }
  return pack("sync", entries, page, { note: en.queues.qboNotBuilt });
}

/** Add each listed job's Next step (the same function the job overview uses). */
export function attachQueueNextSteps(
  queues: Queue[], user: { id: string; role: Role }, facts: Map<string, JobOverviewData>, pmDivisions: readonly Division[] = [],
): Queue[] {
  return queues.map((q) => ({
    ...q,
    items: q.items.map((i) => {
      const f = i.jobId ? facts.get(i.jobId) : undefined;
      return f ? { ...i, nextStep: nextStep({ stage: f.stage, user, facts: f, pmDivisions }) } : i;
    }),
  }));
}

export const listedQueueJobIds = (queues: Queue[]): string[] => [...new Set(queues.flatMap((q) => q.items.map((i) => i.jobId).filter((x): x is string => !!x)))];
