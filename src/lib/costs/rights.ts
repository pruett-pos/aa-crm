// Who sees and changes job costs. Decided in the Session 15 prompt: admin, accounting and the job's Production Manager
// see everything; the job's own estimator sees totals for their own jobs only; crew leaders and CSRs never.
import type { Role } from "../auth/roles.ts";
import type { Division } from "../rules.ts";
import type { CostJob } from "./types.ts";

export type CostRights = {
  /** May open the Costs tab at all. */
  canView: boolean;
  /** May see receipts, suppliers and lines (not only the totals). */
  canSeeDetail: boolean;
  /** May add a cost by hand. */
  canAdd: boolean;
  /** May move, split or void applied costs. */
  canManage: boolean;
};

const NONE: CostRights = { canView: false, canSeeDetail: false, canAdd: false, canManage: false };
const ALL: CostRights = { canView: true, canSeeDetail: true, canAdd: true, canManage: true };

/** A PM is "the job's PM" when they are its production manager or manage one of its trades. */
export function isJobPm(user: { id: string; role: Role }, job: Pick<CostJob, "divisions" | "productionManagerId">, pmDivisions: readonly Division[]): boolean {
  return user.role === "production_manager" && (job.productionManagerId === user.id || job.divisions.some((d) => pmDivisions.includes(d)));
}

export function costRights(user: { id: string; role: Role }, job: Pick<CostJob, "divisions" | "productionManagerId" | "estimatorId">, pmDivisions: readonly Division[]): CostRights {
  switch (user.role) {
    case "admin":
    case "accounting":
      return ALL;
    case "production_manager":
      return isJobPm(user, job, pmDivisions) ? { canView: true, canSeeDetail: true, canAdd: true, canManage: false } : NONE;
    case "estimator":
      return job.estimatorId === user.id ? { canView: true, canSeeDetail: false, canAdd: false, canManage: false } : NONE;
    default:
      return NONE;
  }
}

/**
 * Who reviews a receipt waiting in the queue: admin and accounting always; a PM when its trade is one of theirs, and
 * every PM when the trade is not known yet.
 */
export function canReviewReceipt(user: { role: Role }, suggestedDivision: Division | null, pmDivisions: readonly Division[]): boolean {
  if (user.role === "admin" || user.role === "accounting") return true;
  if (user.role !== "production_manager") return false;
  return suggestedDivision === null || pmDivisions.includes(suggestedDivision);
}
