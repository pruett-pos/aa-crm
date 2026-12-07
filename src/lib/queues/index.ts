import type { QueueData, QueueStore } from "./types.ts";
import { getCostStore } from "../costs/index.ts";
import { toReminder } from "../costs/review-reminders.ts";
import { createPrismaQueueStore } from "./prisma-store.ts";
import { getDb } from "../db.ts";
import { getJobOverviewStore } from "../jobs/index.ts";
import { loadQueues as load } from "./service.ts";
import type { Queue } from "./selection.ts";
import type { AuthUser } from "../auth/store.ts";

const g = globalThis as unknown as { __aaQueueStore?: QueueStore };
export function getQueueStore(): QueueStore {
  return (g.__aaQueueStore ??= createPrismaQueueStore(getDb()));
}
export function loadQueuesFor(user: Pick<AuthUser, "id" | "role">, page = 0, now: Date = new Date()): Promise<Queue[]> {
  return load({ queues: getQueueStore(), overview: getJobOverviewStore(), receipts: () => receiptQueueData(now) }, user, page, now);
}

/** Receipts waiting for review and bills that need accounting, for the Receipts queue. */
async function receiptQueueData(now: Date): Promise<Pick<QueueData, "receipts" | "bills">> {
  const costs = getCostStore();
  const [summaries, bills] = await Promise.all([costs.reviewSummaries(), costs.bills(["failed", "void_needed"])]);
  return {
    receipts: summaries.map((r) => toReminder(r, now)),
    bills: bills.map((b) => ({
      receiptId: b.receiptId, status: b.status as "failed" | "void_needed", supplierName: b.supplierName, invoiceNumber: b.invoiceNumber,
      attempts: b.attempts, lastError: b.lastError, jobId: b.parts[0]?.jobId ?? null,
    })),
  };
}
