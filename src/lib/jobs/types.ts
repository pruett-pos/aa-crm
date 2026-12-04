import type { Division } from "../rules.ts";

/** Everything the job overview page needs about one job, read in one go. */
export type JobOverviewData = {
  id: string;
  jobNumber: number;
  jobType: "retail" | "insurance" | "condition_report";
  stage: string;
  divisions: Division[];
  needsReview: boolean;
  /** Booked as "not sure": the estimator still has to say insurance or retail. */
  jobTypeUnconfirmed?: boolean;
  estimatorId: string | null;
  estimatorName: string | null;
  productionManagerId: string | null;
  customer: { name: string; phone: string | null };
  address: { street: string; city: string; state: string; zip: string };
  contractCents: number | null;
  hasSpecialOrder: boolean;
  depositRequiredCents: number;
  depositPaidCents: number;
  /** Payments collected, voided ones excluded. */
  collectedCents: number;
  contractSigned: boolean;
  materialsOrdered: boolean;
  poReference: string | null;
  trades: { division: Division; status: string; crewLeaderId: string | null; installDate: string | null }[];
  punchTotal: number;
  punchOpen: number;
  hasLiveInvoice: boolean;
};

export interface JobOverviewStore {
  getOverview(jobId: string): Promise<JobOverviewData | null>;
  /** Several jobs at once (for list screens). Unknown ids are left out. */
  getOverviews(jobIds: string[]): Promise<Map<string, JobOverviewData>>;
  pmDivisions(userId: string): Promise<Division[]>;
  /** Moves the job from one stage to another and records it in the stage history. False if the job is no longer in `from`. */
  advanceStage(jobId: string, from: string, to: string, actorId: string): Promise<boolean>;
  /** Sets insurance or retail on a job booked as "not sure" and clears the flag. False if it was already confirmed. */
  confirmJobType(jobId: string, jobType: "insurance" | "retail"): Promise<boolean>;
}
