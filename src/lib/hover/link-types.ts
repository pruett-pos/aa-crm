import type { Division } from "../rules.ts";

export type HoverLinkStatus = "none" | "pending" | "linked" | "error";
export type HoverLinkMethod = "created" | "auto_match";

/** What the Hover link needs to know about a job: who the customer is, where, and the link state. */
export type HoverLinkJob = {
  id: string;
  jobNumber: number;
  stage: string;
  needsReview: boolean;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  street: string;
  city: string;
  state: string;
  zip: string;
  divisions: Division[];
  estimatorId: string | null;
  /** The estimator's CRM email: the Hover user the job is assigned to. */
  estimatorEmail: string | null;
  status: HoverLinkStatus;
  hoverJobId: string | null;
  webUrl: string | null;
  linkMethod: HoverLinkMethod | null;
  /** Name of the Hover user the job went to when the estimator isn't a Hover user; null otherwise. */
  assignedTo: string | null;
  attempts: number;
  nextAttemptAt: Date | null;
  error: string | null;
};

export interface HoverLinkStore {
  getJob(jobId: string): Promise<HoverLinkJob | null>;
  /** Same contract as the CompanyCam store's claim: one atomic lease so two callers never both create a Hover job. */
  claim(jobId: string, now: Date, leaseSeconds: number, opts: { force: boolean; maxAttempts: number }): Promise<HoverLinkJob | null>;
  /** Record the link. False if that Hover job already belongs to another job. */
  setLinked(jobId: string, l: { hoverJobId: string; webUrl: string | null; method: HoverLinkMethod; assignedTo: string | null }): Promise<boolean>;
  setError(jobId: string, e: { error: string; attempts: number; nextAttemptAt: Date }): Promise<void>;
  /** The job that owns this Hover job, if any. */
  hoverJobOwner(hoverJobId: string): Promise<string | null>;
  listNeedingSync(limit: number, now: Date, maxAttempts: number): Promise<HoverLinkJob[]>;
}
