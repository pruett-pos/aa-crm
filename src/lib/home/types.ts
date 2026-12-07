import type { Division } from "../rules.ts";
import type { MaterialReminder } from "../production/material-reminders.ts";
import type { ReceiptReminder } from "../costs/review-reminders.ts";

export type JobType = "retail" | "insurance" | "condition_report";

/** The bit of a job every home list shows. */
export type JobRef = {
  jobId: string;
  jobNumber: number;
  stage: string;
  jobType: JobType;
  /** "100 Example Rd, West Plains" */
  address: string;
  customerName: string;
};

/** A contract prepared for signing and still a draft. */
export type ContractDraftRow = JobRef & { draftCreatedAt: Date };
/** A job at contract_signed (signed contract) with the facts the deposit rule needs. */
export type DepositRow = JobRef & { contractCents: number | null; hasSpecialOrder: boolean; depositPaidCents: number; since: Date };
/** An issued, not voided invoice and what is still owed on its job. */
export type InvoiceRow = JobRef & { invoiceNumber: number; dueOn: string; contractCents: number; collectedCents: number };
export type DepreciationRow = JobRef & { since: Date };
export type ActivityRow = JobRef & { lastActivityAt: Date };
/** A job in a stage where a Production Manager may have something to do; the service keeps the ones whose next step is theirs. */
export type PmCandidateRow = JobRef & { since: Date };
export type CompanyCamErrorRow = JobRef & { error: string | null };
export type HoverErrorRow = JobRef & { error: string | null };
export type PruettRun = { status: string; startedAt: Date; error: string | null; warning: string | null } | null;

export type AttentionData = {
  contractDrafts?: ContractDraftRow[];
  deposits?: DepositRow[];
  invoices?: InvoiceRow[];
  depreciation?: DepreciationRow[];
  activity?: ActivityRow[];
  pmWaiting?: PmCandidateRow[];
  reviewQueueCount?: number;
  pruett?: PruettRun;
  companycamErrors?: CompanyCamErrorRow[];
  hoverErrors?: HoverErrorRow[];
  /** Open material lists past the escalation point, already limited to what this person should see. */
  materialListsOverdue?: MaterialReminder[];
  /** Receipts waiting for review, already limited to what this person should see (homeReceipts in costs/review-reminders.ts). */
  receiptsToReview?: ReceiptReminder[];
  receiptsOverdue?: ReceiptReminder[];
};

export type AppointmentRow = JobRef & { appointmentAt: Date; phone: string | null; estimatorName: string | null };
export type OpenJobRow = JobRef & { createdAt: Date };
export type WonRow = { jobId: string; contractCents: number; wonAt: Date };
export type CrewTradeRow = {
  jobId: string; jobNumber: number; division: Division; status: string; installDate: string | null; address: string;
};

export interface HomeStore {
  // Needs attention (admin, accounting, production manager)
  contractDrafts(): Promise<ContractDraftRow[]>;
  depositCandidates(): Promise<DepositRow[]>;
  overdueInvoiceCandidates(): Promise<InvoiceRow[]>;
  depreciationJobs(): Promise<DepreciationRow[]>;
  /** Open jobs with the time of their latest activity. `divisions` limits a Production Manager to their jobs from contract onward. */
  openJobActivity(scope: { kind: "all" } | { kind: "pm"; userId: string; divisions: Division[] }): Promise<ActivityRow[]>;
  pmCandidates(userId: string, divisions: Division[]): Promise<PmCandidateRow[]>;
  reviewQueueCount(): Promise<number>;
  latestPruettRun(): Promise<PruettRun>;
  companycamErrorJobs(): Promise<CompanyCamErrorRow[]>;
  hoverErrorJobs(): Promise<HoverErrorRow[]>;
  // Estimator and CSR
  /** Appointments within about a day and a half of `around`; the caller picks out the company-time day. */
  appointmentsNear(around: Date, estimatorId: string | null): Promise<AppointmentRow[]>;
  openJobsForEstimator(estimatorId: string): Promise<OpenJobRow[]>;
  wonByEstimator(estimatorId: string, since: Date): Promise<WonRow[]>;
  monthlyGoalCents(estimatorId: string): Promise<number | null>;
  // Crew leader
  crewTrades(userId: string): Promise<CrewTradeRow[]>;
}
