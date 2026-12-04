import type { JobRef } from "../home/types.ts";

/** A job in closeout with what the invoice gate needs about its punchlist and invoices. */
export type ReadyRow = JobRef & {
  contractSigned: boolean;
  itemsTotal: number;
  itemsDone: number;
  hasLiveInvoice: boolean;
  /** When the crew pressed Complete, if they have. */
  completedAt: Date | null;
  completedByName: string | null;
  /** When the job entered closeout, for ordering. */
  since: Date;
};
/** An issued, not voided invoice with the job's contract total and what has been collected on the job. */
export type OwedRow = JobRef & { invoiceNumber: number; dueOn: string; contractCents: number; collectedCents: number };
export type FollowUp = { at: Date; byName: string | null; note: string };
export type DepreciationQueueRow = JobRef & { since: Date; lastFollowUp: FollowUp | null };
export type CompanyCamFailRow = JobRef & { error: string | null };
export type HoverFailRow = JobRef & { error: string | null };
export type PruettFail = { startedAt: Date; error: string | null } | null;
export type QuickBooksEvent = { id: string; at: Date; error: string | null };

export type QueueData = {
  ready: ReadyRow[];
  owed: OwedRow[];
  depreciation: DepreciationQueueRow[];
  companycam: CompanyCamFailRow[];
  hover: HoverFailRow[];
  pruett: PruettFail;
  quickbooks: QuickBooksEvent[];
};

export interface QueueStore {
  readyCandidates(): Promise<ReadyRow[]>;
  invoicedWithBalance(): Promise<OwedRow[]>;
  depreciationQueue(): Promise<DepreciationQueueRow[]>;
  companycamFailures(): Promise<CompanyCamFailRow[]>;
  hoverFailures(): Promise<HoverFailRow[]>;
  latestPruettFailure(): Promise<PruettFail>;
  quickbooksErrors(): Promise<QuickBooksEvent[]>;
  /** Job stage, or null when there is no such job. */
  jobStage(jobId: string): Promise<string | null>;
  addFollowUp(jobId: string, note: string, userId: string): Promise<void>;
}
