// A job booked as "not sure" is saved as retail and flagged. The job's estimator (or admin) settles it here.
import { canAdvanceStage } from "./next-step.ts";
import type { JobOverviewData, JobOverviewStore } from "./types.ts";

export type ConfirmJobTypeResult = { ok: true; from: "retail"; to: "insurance" | "retail" } | { ok: false; error: "not_found" | "forbidden" | "invalid_type" | "already_confirmed" };

export async function confirmJobType(
  store: Pick<JobOverviewStore, "getOverview" | "confirmJobType">,
  user: { id: string; role: import("../auth/roles.ts").Role },
  jobId: string,
  jobType: string,
): Promise<ConfirmJobTypeResult & { job?: JobOverviewData }> {
  if (jobType !== "insurance" && jobType !== "retail") return { ok: false, error: "invalid_type" };
  const job = await store.getOverview(jobId);
  if (!job) return { ok: false, error: "not_found" };
  if (!canAdvanceStage(user, job)) return { ok: false, error: "forbidden" };
  if (!job.jobTypeUnconfirmed) return { ok: false, error: "already_confirmed" };
  if (!(await store.confirmJobType(jobId, jobType))) return { ok: false, error: "already_confirmed" };
  return { ok: true, from: "retail", to: jobType, job };
}
