// Who may open a receipt's file: a reviewer of a waiting receipt, or someone who sees cost detail on a job it is applied to.
import { canReviewReceipt, costRights } from "./rights.ts";
import type { CostActor, CostStore } from "./types.ts";

export async function canSeeReceiptFile(store: CostStore, actor: Pick<CostActor, "id" | "role">, receiptId: string): Promise<boolean> {
  const r = await store.receipt(receiptId);
  if (!r) return false;
  const pm = actor.role === "production_manager" ? await store.pmDivisions(actor.id) : [];
  if (r.status === "needs_review" && canReviewReceipt(actor, r.suggestedDivision, pm)) return true;
  if (actor.role === "admin" || actor.role === "accounting") return true;
  for (const jobId of await store.receiptJobIds(receiptId)) {
    const job = await store.job(jobId);
    if (job && costRights(actor, job, pm).canSeeDetail) return true;
  }
  return false;
}
