// The only stage changes the job overview makes itself: the early steps that had no screen before. Everything from
// "Build packages" onward already moves stages through its own screen (select package, sign, payments, production...).
import type { Role } from "../auth/roles.ts";
import { canAdvanceStage } from "./next-step.ts";
import type { JobStage } from "./stage-display.ts";

/** Allowed moves: from -> to, and which job types it applies to. */
export const ADVANCE_RULES: readonly { from: JobStage; to: JobStage; jobTypes: readonly string[] }[] = [
  { from: "appointment_set", to: "inspected", jobTypes: ["retail", "insurance", "condition_report"] },
  { from: "inspected", to: "contingency_signed", jobTypes: ["insurance"] },
  { from: "contingency_signed", to: "claim_approved", jobTypes: ["insurance"] },
];

export type AdvanceError = "forbidden" | "not_allowed";

export function checkAdvance(
  user: { id: string; role: Role },
  job: { stage: string; jobType: string; estimatorId: string | null },
  to: string,
): { ok: true } | { ok: false; error: AdvanceError } {
  if (!canAdvanceStage(user, job)) return { ok: false, error: "forbidden" };
  const rule = ADVANCE_RULES.find((r) => r.from === job.stage && r.to === to && r.jobTypes.includes(job.jobType));
  return rule ? { ok: true } : { ok: false, error: "not_allowed" };
}
