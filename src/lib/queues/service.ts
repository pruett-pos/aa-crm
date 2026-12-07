import type { AuthUser } from "../auth/store.ts";
import type { JobOverviewStore } from "../jobs/types.ts";
import { attachQueueNextSteps, canSeeQueues, listedQueueJobIds, selectQueues, type Queue } from "./selection.ts";
import type { QueueData, QueueStore } from "./types.ts";

export class QueueError extends Error {
  code: "forbidden" | "not_found" | "wrong_stage" | "note_invalid";
  constructor(code: QueueError["code"]) { super(code); this.code = code; }
}

/** The four queues with each job's Next step, for admin and accounting only. */
export async function loadQueues(
  deps: { queues: QueueStore; overview: JobOverviewStore; receipts?: () => Promise<Pick<QueueData, "receipts" | "bills">> }, user: Pick<AuthUser, "id" | "role">, page = 0, now: Date = new Date(),
): Promise<Queue[]> {
  if (!canSeeQueues(user.role)) throw new QueueError("forbidden");
  const { queues: q } = deps;
  const [ready, owed, depreciation, companycam, hover, pruett, quickbooks] = await Promise.all([
    q.readyCandidates(), q.invoicedWithBalance(), q.depreciationQueue(), q.companycamFailures(), q.hoverFailures(), q.latestPruettFailure(), q.quickbooksErrors(),
  ]);
  // A receipts problem never breaks the other queues.
  const receipts = deps.receipts ? await deps.receipts().catch(() => ({})) : {};
  const queues = selectQueues({ ready, owed, depreciation, companycam, hover, pruett, quickbooks, ...receipts }, now, page);
  const facts = await deps.overview.getOverviews(listedQueueJobIds(queues));
  return attachQueueNextSteps(queues, { id: user.id, role: user.role }, facts);
}

export const FOLLOWUP_MAX = 300;
/** Record a follow-up on a depreciation check. Admin and accounting only, and only while the job is waiting on depreciation. */
export async function logFollowUp(store: QueueStore, user: Pick<AuthUser, "id" | "role">, jobId: string, rawNote: unknown): Promise<void> {
  if (!canSeeQueues(user.role)) throw new QueueError("forbidden");
  const note = typeof rawNote === "string" ? rawNote.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (note.length < 1 || note.length > FOLLOWUP_MAX) throw new QueueError("note_invalid");
  const stage = await store.jobStage(jobId);
  if (stage === null) throw new QueueError("not_found");
  if (stage !== "depreciation_pending") throw new QueueError("wrong_stage");
  await store.addFollowUp(jobId, note, user.id);
}
