// In-memory CostStore for tests. Mirrors the Prisma store's rules (unique invoice key, status guards, bill outbox).
import type { Division } from "../rules.ts";
import { invoiceKey } from "./logic.ts";
import type {
  BillRow, BillStatus, CostJob, CostKind, CostPart, CostRow, CostStore, CreateResult, NewReceipt, PlannedTrade, ReceiptFields,
  ReceiptRow, ReceiptStatus, Supplier,
} from "./types.ts";

type StoredReceipt = ReceiptRow & { file: NewReceipt["file"] };
type StoredCost = CostPart & { id: string; receiptId: string; status: "applied" | "void"; appliedBy: string | null; voidReason: string | null; voidedBy: string | null; createdAt: Date };
type StoredBill = { receiptId: string; status: BillStatus; requestId: string; qboBillId: string | null; attempts: number; lastError: string | null };

export class MemoryCostStore implements CostStore {
  jobs = new Map<string, CostJob>();
  pm = new Map<string, Division[]>();
  plan = new Map<string, PlannedTrade[]>();
  names = new Map<string, string>();
  receipts = new Map<string, StoredReceipt>();
  costs: StoredCost[] = [];
  billRows = new Map<string, StoredBill>();
  accounts: Partial<Record<CostKind, string>> = {};
  private n = 0;
  private id = (p: string) => `${p}${++this.n}`;

  async job(jobId: string) { const j = this.jobs.get(jobId); return j ? { ...j, divisions: [...j.divisions] } : null; }
  async pmDivisions(userId: string) { return [...(this.pm.get(userId) ?? [])]; }
  async planned(jobId: string) { return (this.plan.get(jobId) ?? []).map((p) => ({ ...p })); }

  async jobCosts(jobId: string): Promise<CostRow[]> {
    return this.costs.filter((c) => c.jobId === jobId).map((c) => {
      const r = this.receipts.get(c.receiptId)!;
      return {
        id: c.id, receiptId: c.receiptId, jobId: c.jobId, division: c.division, kind: c.kind, subtotalCents: c.subtotalCents, taxCents: c.taxCents,
        totalCents: c.totalCents, status: c.status, appliedBy: c.appliedBy, appliedByName: c.appliedBy ? this.names.get(c.appliedBy) ?? null : null,
        voidReason: c.voidReason, createdAt: c.createdAt,
        receipt: { supplierName: r.supplierName, invoiceNumber: r.invoiceNumber, invoiceDate: r.invoiceDate, hasFile: r.hasFile, source: r.source, billStatus: this.billRows.get(c.receiptId)?.status ?? null },
      };
    });
  }

  async findReceipt(supplier: Supplier, invoiceNumber: string) {
    const k = invoiceKey(invoiceNumber);
    const r = [...this.receipts.values()].find((x) => x.supplier === supplier && invoiceKey(x.invoiceNumber) === k);
    return r ? { id: r.id, status: r.status } : null;
  }
  async receipt(id: string) { const r = this.receipts.get(id); if (!r) return null; const { file: _f, ...row } = r; return structuredClone(row); }
  async receiptFile(id: string) { const f = this.receipts.get(id)?.file; return f ? { ...f } : null; }
  async receiptJobIds(id: string) { return [...new Set(this.costs.filter((c) => c.receiptId === id).map((c) => c.jobId))]; }
  async receiptsToReview() {
    const waiting = [...this.receipts.values()].filter((r) => r.status === "needs_review").sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return Promise.all(waiting.map(async (r) => (await this.receipt(r.id))!));
  }

  async reviewSummaries() {
    return (await this.receiptsToReview()).map(({ id, supplierName, invoiceNumber, totalCents, suggestedDivision, createdAt }) => ({ id, supplierName, invoiceNumber, totalCents, suggestedDivision, createdAt }));
  }

  private addCosts(receiptId: string, parts: CostPart[], by: string | null) {
    for (const p of parts) this.costs.push({ ...p, id: this.id("c"), receiptId, status: "applied", appliedBy: by, voidReason: null, voidedBy: null, createdAt: new Date() });
    if (!this.billRows.has(receiptId)) this.billRows.set(receiptId, { receiptId, status: "waiting_for_quickbooks", requestId: this.id("req"), qboBillId: null, attempts: 0, lastError: null });
  }

  async createReceipt(r: NewReceipt, parts: CostPart[], appliedBy: string | null): Promise<CreateResult> {
    const dup = await this.findReceipt(r.supplier, r.invoiceNumber);
    if (dup) return { ok: false, reason: "duplicate", existingId: dup.id };
    const id = this.id("r");
    const { file, lines, extraction: _e, ...rest } = r;
    this.receipts.set(id, {
      ...rest, id, status: parts.length ? "applied" : "needs_review", hasFile: !!file, fileMime: file?.mime ?? null, file, reviewNote: null,
      reviewedBy: parts.length && appliedBy ? appliedBy : null, createdAt: this.now ?? new Date(), lines: lines.map((l) => ({ ...l })),
    });
    if (parts.length) this.addCosts(id, parts, appliedBy);
    return { ok: true, receiptId: id };
  }
  /** Test hook: the time new receipts are stamped with. */
  now: Date | null = null;

  private setStatus(id: string, from: ReceiptStatus, to: ReceiptStatus, by: string, note: string | null = null) {
    const r = this.receipts.get(id);
    if (!r || r.status !== from) return false;
    r.status = to; r.reviewedBy = by; if (note !== null) r.reviewNote = note;
    return true;
  }

  async applyReceipt(id: string, fields: ReceiptFields | null, parts: CostPart[], reviewerId: string) {
    const r = this.receipts.get(id);
    if (!r || r.status !== "needs_review") return false;
    if (fields) Object.assign(r, fields);
    this.setStatus(id, "needs_review", "applied", reviewerId);
    this.addCosts(id, parts, reviewerId);
    return true;
  }
  async closeReceipt(id: string, to: "not_a_job_cost" | "void", reviewerId: string, note: string | null) { return this.setStatus(id, "needs_review", to, reviewerId, note); }

  private voidCosts(id: string, by: string, reason: string) {
    for (const c of this.costs) if (c.receiptId === id && c.status === "applied") { c.status = "void"; c.voidedBy = by; c.voidReason = reason; }
  }
  async reallocate(id: string, parts: CostPart[], actorId: string, reason: string) {
    const r = this.receipts.get(id);
    const bill = this.billRows.get(id);
    if (!r || r.status !== "applied" || (bill && (bill.qboBillId !== null || bill.status === "done" || bill.status === "pending" || bill.status === "void_needed"))) return false;
    this.voidCosts(id, actorId, reason);
    this.addCosts(id, parts, actorId);
    return true;
  }
  async voidApplied(id: string, actorId: string, reason: string) {
    const r = this.receipts.get(id);
    if (!r || r.status !== "applied") return { ok: false, billFlagged: false };
    this.voidCosts(id, actorId, reason);
    r.status = "void"; r.reviewNote = reason;
    const bill = this.billRows.get(id);
    let billFlagged = false;
    if (bill) { if (bill.qboBillId) { bill.status = "void_needed"; billFlagged = true; } else bill.status = "voided"; }
    return { ok: true, billFlagged };
  }

  async bills(statuses: BillStatus[]): Promise<BillRow[]> {
    return [...this.billRows.values()].filter((b) => statuses.includes(b.status)).map((b) => {
      const r = this.receipts.get(b.receiptId)!;
      return {
        ...b, supplier: r.supplier, supplierName: r.supplierName, invoiceNumber: r.invoiceNumber, invoiceDate: r.invoiceDate, totalCents: r.totalCents, file: r.file,
        parts: this.costs.filter((c) => c.receiptId === b.receiptId).map((c) => ({ jobId: c.jobId, customerId: this.jobs.get(c.jobId)?.customerId ?? "", division: c.division, kind: c.kind, totalCents: c.totalCents, status: c.status })),
      };
    });
  }
  async updateBill(receiptId: string, p: { status: BillStatus; qboBillId?: string | null; lastError?: string | null; attemptsDelta?: number }) {
    const b = this.billRows.get(receiptId);
    if (!b) return;
    b.status = p.status;
    if (p.qboBillId !== undefined) b.qboBillId = p.qboBillId;
    if (p.lastError !== undefined) b.lastError = p.lastError;
    b.attempts += p.attemptsDelta ?? 0;
  }
  async costAccounts() { return { ...this.accounts }; }
  async setCostAccount(kind: CostKind, name: string) { this.accounts[kind] = name; }
}
