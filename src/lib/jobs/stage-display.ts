// One place that turns a job stage into plain English and a color group. Screens never print a raw stage value.
import { en } from "../../i18n/en.ts";

/** Every value of the database enum job_stage (db/schema.sql). tests/stage-display.test.ts keeps this in step with it. */
export const JOB_STAGES = [
  "new_lead", "appointment_set", "inspected", "contingency_signed", "claim_approved",
  "scope_presented", "contract_signed", "deposit_collected", "materials_ordered",
  "scheduled", "in_production", "closeout_punchlist", "invoiced",
  "depreciation_pending", "paid_in_full", "lost", "cancelled_after_approval",
] as const;
export type JobStage = (typeof JOB_STAGES)[number];

export const STAGE_GROUPS = ["lead", "selling", "production", "billing", "done", "lost"] as const;
export type StageGroup = (typeof STAGE_GROUPS)[number];

export const STAGE_DISPLAY: Record<JobStage, { label: string; group: StageGroup }> = {
  new_lead: { label: en.stages.new_lead, group: "lead" },
  appointment_set: { label: en.stages.appointment_set, group: "lead" },
  inspected: { label: en.stages.inspected, group: "selling" },
  contingency_signed: { label: en.stages.contingency_signed, group: "selling" },
  claim_approved: { label: en.stages.claim_approved, group: "selling" },
  scope_presented: { label: en.stages.scope_presented, group: "selling" },
  contract_signed: { label: en.stages.contract_signed, group: "selling" },
  deposit_collected: { label: en.stages.deposit_collected, group: "production" },
  materials_ordered: { label: en.stages.materials_ordered, group: "production" },
  scheduled: { label: en.stages.scheduled, group: "production" },
  in_production: { label: en.stages.in_production, group: "production" },
  closeout_punchlist: { label: en.stages.closeout_punchlist, group: "billing" },
  invoiced: { label: en.stages.invoiced, group: "billing" },
  depreciation_pending: { label: en.stages.depreciation_pending, group: "billing" },
  paid_in_full: { label: en.stages.paid_in_full, group: "done" },
  lost: { label: en.stages.lost, group: "lost" },
  cancelled_after_approval: { label: en.stages.cancelled_after_approval, group: "lost" },
};

/** Label and group for any stage string; an unrecognised value shows a generic label, never the raw text. */
export function stageDisplay(stage: string): { label: string; group: StageGroup } {
  return (STAGE_DISPLAY as Record<string, { label: string; group: StageGroup }>)[stage] ?? { label: en.stages.unknown, group: "lead" };
}

export const stageLabel = (stage: string): string => stageDisplay(stage).label;
