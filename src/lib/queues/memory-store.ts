import type { DepreciationQueueRow, FollowUp, QueueStore } from "./types.ts";
import type { CompanyCamFailRow, HoverFailRow, OwedRow, PruettFail, QuickBooksEvent, ReadyRow } from "./types.ts";

/** In-memory store for tests. Not used by the app. */
export class MemoryQueueStore implements QueueStore {
  ready: ReadyRow[] = [];
  owed: OwedRow[] = [];
  depreciation: DepreciationQueueRow[] = [];
  companycam: CompanyCamFailRow[] = [];
  hover: HoverFailRow[] = [];
  pruett: PruettFail = null;
  quickbooks: QuickBooksEvent[] = [];
  stages = new Map<string, string>();
  followUps: (FollowUp & { jobId: string; userId: string })[] = [];

  async readyCandidates() { return this.ready; }
  async invoicedWithBalance() { return this.owed; }
  async depreciationQueue() { return this.depreciation; }
  async companycamFailures() { return this.companycam; }
  async hoverFailures() { return this.hover; }
  async latestPruettFailure() { return this.pruett; }
  async quickbooksErrors() { return this.quickbooks; }
  async jobStage(jobId: string) { return this.stages.get(jobId) ?? null; }
  async addFollowUp(jobId: string, note: string, userId: string) { this.followUps.push({ jobId, userId, note, at: new Date(), byName: userId }); }
}
