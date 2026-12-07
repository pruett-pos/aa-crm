// Job costs: supplier receipts (invoices, credit memos) applied to jobs as actual costs. See SPEC "Job costs".
import type { Role } from "../auth/roles.ts";
import type { Division } from "../rules.ts";

export const COST_KINDS = ["material", "labor", "disposal", "rental", "other"] as const;
export type CostKind = (typeof COST_KINDS)[number];
export const SUPPLIERS = ["pruett", "srs", "beacon", "abc", "other"] as const;
export type Supplier = (typeof SUPPLIERS)[number];
export type ReceiptStatus = "needs_review" | "applied" | "not_a_job_cost" | "void";
export type ReceiptSource = "manual" | "email";
export type BillStatus = "waiting_for_quickbooks" | "pending" | "done" | "failed" | "void_needed" | "voided";

export type CostActor = { id: string; role: Role; email: string };

/** One of the agent's job suggestions for a receipt, with why. */
export type Suggestion = { jobId: string; jobNumber: number; score: number; why: string[]; label: string };

export type ReceiptFields = {
  supplier: Supplier;
  supplierName: string;
  invoiceNumber: string;
  invoiceDate: string | null;          // YYYY-MM-DD
  poNumber: string | null;
  jobReference: string | null;
  shipTo: string | null;
  customerName: string | null;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  kindHint: CostKind | null;
};

export type ReceiptLine = { sku: string | null; description: string; quantity: number | null; unit: string | null; unitCostCents: number | null; amountCents: number };

export type NewReceipt = ReceiptFields & {
  source: ReceiptSource;
  file: { data: Uint8Array; mime: string; name: string } | null;
  emailMessageId: string | null;
  suggestedDivision: Division | null;
  matchConfidence: number | null;
  matchReason: string | null;
  suggestions: Suggestion[];
  extraction: unknown;
  createdBy: string | null;            // null: the receipt agent
  lines: ReceiptLine[];
};

/** One part of a receipt applied to a job and trade. */
export type CostPart = { jobId: string; division: Division; kind: CostKind; subtotalCents: number; taxCents: number; totalCents: number };

export type ReceiptRow = ReceiptFields & {
  id: string;
  source: ReceiptSource;
  status: ReceiptStatus;
  hasFile: boolean;
  fileMime: string | null;
  emailMessageId: string | null;
  suggestedDivision: Division | null;
  matchConfidence: number | null;
  matchReason: string | null;
  suggestions: Suggestion[];
  reviewNote: string | null;
  createdBy: string | null;
  reviewedBy: string | null;
  createdAt: Date;
  lines: ReceiptLine[];
};

/** Just enough of a receipt waiting for review for the home screen, badge and queue counts (no file, no lines). */
export type ReviewSummary = Pick<ReceiptRow, "id" | "supplierName" | "invoiceNumber" | "totalCents" | "suggestedDivision" | "createdAt">;

export type CostRow = CostPart & {
  id: string;
  receiptId: string;
  status: "applied" | "void";
  appliedBy: string | null;
  appliedByName: string | null;
  voidReason: string | null;
  createdAt: Date;
  receipt: { supplierName: string; invoiceNumber: string; invoiceDate: string | null; hasFile: boolean; source: ReceiptSource; billStatus: BillStatus | null };
};

/** What the Costs tab and the rights need about a job. */
export type CostJob = {
  id: string;
  jobNumber: number;
  stage: string;
  divisions: Division[];
  estimatorId: string | null;
  productionManagerId: string | null;
  contractCents: number | null;
  customerId: string;
};

/** Planned cost of one trade, from the selected scope's lines by kind. */
export type PlannedTrade = { division: Division; materialCents: number; laborCents: number; otherCents: number };

export type BillRow = {
  receiptId: string; status: BillStatus; requestId: string; qboBillId: string | null; attempts: number; lastError: string | null;
  supplier: Supplier; supplierName: string; invoiceNumber: string; invoiceDate: string | null; totalCents: number;
  parts: { jobId: string; customerId: string; division: Division; kind: CostKind; totalCents: number; status: "applied" | "void" }[];
  file: { data: Uint8Array; mime: string; name: string } | null;
};

export type CreateResult = { ok: true; receiptId: string } | { ok: false; reason: "duplicate"; existingId: string };

export interface CostStore {
  job(jobId: string): Promise<CostJob | null>;
  pmDivisions(userId: string): Promise<Division[]>;
  planned(jobId: string): Promise<PlannedTrade[]>;
  jobCosts(jobId: string): Promise<CostRow[]>;

  findReceipt(supplier: Supplier, invoiceNumber: string): Promise<{ id: string; status: ReceiptStatus } | null>;
  receipt(id: string): Promise<ReceiptRow | null>;
  receiptFile(id: string): Promise<{ data: Uint8Array; mime: string; name: string } | null>;
  /** Jobs a receipt is (or was) applied to: for who may open its file. */
  receiptJobIds(id: string): Promise<string[]>;
  receiptsToReview(): Promise<ReceiptRow[]>;
  reviewSummaries(): Promise<ReviewSummary[]>;

  /** Inserts the receipt with its lines. With parts it is applied at once (and a bill is queued); without, it waits for review. */
  createReceipt(r: NewReceipt, parts: CostPart[], appliedBy: string | null): Promise<CreateResult>;
  /** needs_review only. Corrects fields, applies the parts and queues the bill. False if it was no longer waiting. */
  applyReceipt(id: string, fields: ReceiptFields | null, parts: CostPart[], reviewerId: string): Promise<boolean>;
  /** needs_review only: marks it not a job cost, or void. */
  closeReceipt(id: string, to: "not_a_job_cost" | "void", reviewerId: string, note: string | null): Promise<boolean>;
  /** applied only: voids its current costs and applies new parts (a move or a split). False if the bill is already in QuickBooks. */
  reallocate(id: string, parts: CostPart[], actorId: string, reason: string): Promise<boolean>;
  /** applied only: voids every cost, the receipt, and the bill (or flags it for accounting if it is in QuickBooks). */
  voidApplied(id: string, actorId: string, reason: string): Promise<{ ok: boolean; billFlagged: boolean }>;

  bills(statuses: BillStatus[]): Promise<BillRow[]>;
  updateBill(receiptId: string, patch: { status: BillStatus; qboBillId?: string | null; lastError?: string | null; attemptsDelta?: number }): Promise<void>;
  costAccounts(): Promise<Partial<Record<CostKind, string>>>;
  setCostAccount(kind: CostKind, name: string, actorId: string): Promise<void>;
}
