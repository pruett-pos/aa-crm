// Job costs: the Costs tab, adding a cost by hand, and what a reviewer does with a receipt (apply, split, move, void).
// Money math comes from rules.ts. Every change is audited by the caller's `audit` function.
import type { AuditEntry } from "../audit/index.ts";
import {
  actualCostCents, actualMarginBps, costVarianceCents, receiptTotalsAddUp, splitAddsUp, splitReceiptParts, type Division,
} from "../rules.ts";
import { canReviewReceipt, costRights, type CostRights } from "./rights.ts";
import { COST_KINDS } from "./types.ts";
import type {
  CostActor, CostJob, CostKind, CostPart, CostRow, CostStore, ReceiptFields, ReceiptLine, ReceiptRow, Supplier,
} from "./types.ts";

export class CostError extends Error {
  code: string;
  existingId?: string;
  constructor(code: string, message = code, existingId?: string) { super(message); this.code = code; this.existingId = existingId; }
}

export type Audit = (actor: CostActor | null, entry: AuditEntry) => Promise<void>;

/** The form of an invoice number used to spot duplicates: no spaces, any case. */
export const invoiceKey = (s: string) => s.replace(/\s/g, "").toLowerCase();

const money = (c: number) => `$${(c / 100).toFixed(2)}`;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const RECEIPT_FILE_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/heic", "image/webp"] as const;

export function checkFields(f: ReceiptFields, lines: readonly ReceiptLine[] = []): void {
  if (!f.invoiceNumber.trim()) throw new CostError("invoice_number_missing");
  if (!f.supplierName.trim()) throw new CostError("supplier_missing");
  if (!receiptTotalsAddUp({ subtotalCents: f.subtotalCents, taxCents: f.taxCents, totalCents: f.totalCents, lineAmountsCents: lines.map((l) => l.amountCents) })) {
    throw new CostError("totals_dont_add_up", "Subtotal plus tax must equal the total (and the lines must add up to the subtotal).");
  }
}

export function checkFile(file: { data: Uint8Array; mime: string } | null): void {
  if (!file) return;
  if (!(RECEIPT_FILE_TYPES as readonly string[]).includes(file.mime)) throw new CostError("bad_type");
  if (file.data.byteLength > MAX_FILE_BYTES) throw new CostError("too_large");
}

async function loadJob(store: CostStore, jobId: string): Promise<CostJob> {
  const job = await store.job(jobId);
  if (!job) throw new CostError("not_found");
  return job;
}

async function rightsFor(store: CostStore, actor: CostActor, job: CostJob): Promise<CostRights> {
  const pm = actor.role === "production_manager" ? await store.pmDivisions(actor.id) : [];
  return costRights(actor, job, pm);
}

// ---------- the Costs tab ----------

export type TradeCosts = {
  division: Division;
  planned: { materialCents: number; laborCents: number; otherCents: number; totalCents: number };
  actualCents: number;
  varianceCents: number;
  byKind: Partial<Record<CostKind, number>>;
};
export type CostView = {
  rights: CostRights;
  job: CostJob;
  trades: TradeCosts[];
  totals: { plannedCents: number; actualCents: number; varianceCents: number; contractCents: number | null; actualMarginBps: number | null; plannedMarginBps: number | null };
  /** Receipts and lines: only for those who may see detail. */
  costs: CostRow[] | null;
};

export async function costView(store: CostStore, actor: CostActor, jobId: string): Promise<CostView> {
  const job = await loadJob(store, jobId);
  const rights = await rightsFor(store, actor, job);
  if (!rights.canView) throw new CostError("forbidden");
  const [planned, costs] = await Promise.all([store.planned(jobId), store.jobCosts(jobId)]);
  const divisions = [...new Set([...job.divisions, ...planned.map((p) => p.division), ...costs.map((c) => c.division)])];
  const trades = divisions.map((division): TradeCosts => {
    const p = planned.find((x) => x.division === division) ?? { materialCents: 0, laborCents: 0, otherCents: 0 };
    const mine = costs.filter((c) => c.division === division);
    const actual = actualCostCents(mine);
    const plannedTotal = p.materialCents + p.laborCents + p.otherCents;
    const byKind: Partial<Record<CostKind, number>> = {};
    for (const c of mine) if (c.status === "applied") byKind[c.kind] = (byKind[c.kind] ?? 0) + c.totalCents;
    return {
      division, planned: { materialCents: p.materialCents, laborCents: p.laborCents, otherCents: p.otherCents, totalCents: plannedTotal },
      actualCents: actual, varianceCents: costVarianceCents(plannedTotal, actual), byKind,
    };
  });
  const plannedCents = trades.reduce((n, t) => n + t.planned.totalCents, 0);
  const actual = actualCostCents(costs);
  const contract = job.contractCents;
  return {
    rights, job, trades,
    totals: {
      plannedCents, actualCents: actual, varianceCents: costVarianceCents(plannedCents, actual), contractCents: contract,
      actualMarginBps: contract ? actualMarginBps(contract, actual) : null,
      // No selected scope yet means no planned cost: a planned margin of 100% would mislead.
      plannedMarginBps: contract && plannedCents > 0 ? actualMarginBps(contract, plannedCents) : null,
    },
    costs: rights.canSeeDetail ? costs : null,
  };
}

// ---------- adding a cost by hand ----------

export type ManualCost = {
  fields: ReceiptFields;
  division: Division;
  kind: CostKind;
  lines?: ReceiptLine[];
  file: { data: Uint8Array; mime: string; name: string } | null;
};

export async function addCost(store: CostStore, actor: CostActor, jobId: string, input: ManualCost, audit: Audit): Promise<{ receiptId: string }> {
  const job = await loadJob(store, jobId);
  if (!(await rightsFor(store, actor, job)).canAdd) throw new CostError("forbidden");
  if (!job.divisions.includes(input.division)) throw new CostError("division_not_on_job");
  checkFields(input.fields, input.lines);
  checkFile(input.file);
  const f = input.fields;
  const part: CostPart = { jobId, division: input.division, kind: input.kind, subtotalCents: f.subtotalCents, taxCents: f.taxCents, totalCents: f.totalCents };
  const r = await store.createReceipt({
    ...f, source: "manual", file: input.file, emailMessageId: null, suggestedDivision: input.division, matchConfidence: null,
    matchReason: null, suggestions: [], extraction: null, createdBy: actor.id, lines: input.lines ?? [],
  }, [part], actor.id);
  if (!r.ok) throw new CostError("duplicate_invoice", `${f.supplierName} invoice ${f.invoiceNumber} is already in the CRM.`, r.existingId);
  await audit(actor, {
    action: "cost.created", entityType: "job", entityId: jobId,
    summary: `Added ${f.supplierName} invoice ${f.invoiceNumber} (${money(f.totalCents)}) to job ${job.jobNumber}, ${input.division}`,
    details: { receiptId: r.receiptId, kind: input.kind, totalCents: f.totalCents },
  });
  return { receiptId: r.receiptId };
}

// ---------- the review queue ----------

/** A reviewer's part: which job and trade, what kind, and how much of the receipt's total. */
export type PartInput = { jobId: string; division: Division; kind: CostKind; totalCents: number };

async function checkParts(store: CostStore, actor: CostActor, totalCents: number, input: PartInput[]): Promise<CostJob[]> {
  if (input.length === 0) throw new CostError("no_parts");
  if (input.length > 1 && !splitAddsUp(totalCents, input.map((p) => p.totalCents))) throw new CostError("split_doesnt_add_up", "The parts must add up to the receipt's total.");
  if (input.length === 1 && input[0].totalCents !== totalCents) throw new CostError("split_doesnt_add_up");
  const jobs: CostJob[] = [];
  for (const p of input) {
    const job = await loadJob(store, p.jobId);
    if (!job.divisions.includes(p.division)) throw new CostError("division_not_on_job");
    if (!(await rightsFor(store, actor, job)).canAdd) throw new CostError("forbidden");
    jobs.push(job);
  }
  return jobs;
}

const toParts = (f: Pick<ReceiptFields, "subtotalCents" | "taxCents" | "totalCents">, input: PartInput[]): CostPart[] => {
  const amounts = input.length === 1 ? [{ subtotalCents: f.subtotalCents, taxCents: f.taxCents, totalCents: f.totalCents }] : splitReceiptParts(f, input.map((p) => p.totalCents));
  return input.map((p, i) => ({ jobId: p.jobId, division: p.division, kind: p.kind, ...amounts[i] }));
};

async function reviewable(store: CostStore, actor: CostActor, id: string): Promise<ReceiptRow> {
  const r = await store.receipt(id);
  if (!r) throw new CostError("not_found");
  const pm = actor.role === "production_manager" ? await store.pmDivisions(actor.id) : [];
  if (!canReviewReceipt(actor, r.suggestedDivision, pm)) throw new CostError("forbidden");
  return r;
}

const FIELD_KEYS: (keyof ReceiptFields)[] = ["supplier", "supplierName", "invoiceNumber", "invoiceDate", "poNumber", "jobReference", "shipTo", "customerName", "subtotalCents", "taxCents", "totalCents", "kindHint"];

/** Apply a waiting receipt to one job, or split it between jobs or trades. Fields can be corrected first. */
export async function applyReceipt(
  store: CostStore, actor: CostActor, id: string, a: { fields?: ReceiptFields; parts: PartInput[] }, audit: Audit,
): Promise<void> {
  const r = await reviewable(store, actor, id);
  if (r.status !== "needs_review") throw new CostError("not_waiting");
  const fields = a.fields ?? r;
  checkFields(fields, a.fields ? [] : r.lines);
  const changed = a.fields ? FIELD_KEYS.filter((k) => a.fields![k] !== r[k]) : [];
  if (changed.includes("supplier") || changed.includes("invoiceNumber")) {
    const other = await store.findReceipt(fields.supplier as Supplier, fields.invoiceNumber);
    if (other && other.id !== id) throw new CostError("duplicate_invoice", `${fields.supplierName} invoice ${fields.invoiceNumber} is already in the CRM.`, other.id);
  }
  const jobs = await checkParts(store, actor, fields.totalCents, a.parts);
  const ok = await store.applyReceipt(id, changed.length ? fields : null, toParts(fields, a.parts), actor.id);
  if (!ok) throw new CostError("not_waiting");
  if (changed.length) {
    await audit(actor, {
      action: "receipt.fields_corrected", entityType: "cost_receipt", entityId: id, summary: `Corrected ${changed.join(", ")} on ${fields.supplierName} invoice ${fields.invoiceNumber}`,
      details: { changed: Object.fromEntries(changed.map((k) => [k, { from: r[k], to: fields[k] }])) },
    });
  }
  const where = a.parts.map((p, i) => `job ${jobs[i].jobNumber} ${p.division} ${money(p.totalCents)}`).join("; ");
  await audit(actor, {
    action: a.parts.length > 1 ? "cost.split" : "cost.applied", entityType: "cost_receipt", entityId: id,
    summary: `${a.parts.length > 1 ? "Split" : "Applied"} ${fields.supplierName} invoice ${fields.invoiceNumber} (${money(fields.totalCents)}): ${where}`,
    details: { parts: a.parts, agentSuggestion: r.suggestions[0] ?? null, agentConfidence: r.matchConfidence },
  });
}

/** Settings > Costs: the QuickBooks expense account for each kind of cost. Admin only; audited. Blank clears it. */
export async function setCostAccounts(store: CostStore, actor: CostActor, accounts: Partial<Record<CostKind, string>>, audit: Audit): Promise<void> {
  if (actor.role !== "admin") throw new CostError("forbidden");
  const before = await store.costAccounts();
  const changed: Record<string, { from: string | null; to: string | null }> = {};
  for (const kind of COST_KINDS) {
    if (!(kind in accounts)) continue;
    const to = (accounts[kind] ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
    const from = before[kind] ?? "";
    if (to === from) continue;
    await store.setCostAccount(kind, to, actor.id);
    changed[kind] = { from: from || null, to: to || null };
  }
  if (Object.keys(changed).length === 0) return;
  await audit(actor, {
    action: "settings.cost_accounts_updated", entityType: "cost_kind_accounts", entityId: "all",
    summary: `Changed the QuickBooks expense account for ${Object.keys(changed).join(", ")}`, details: { changed },
  });
}

/** Not a job cost (e.g. shop supplies, a statement), or void (a mistake, a test). */
export async function closeReceipt(store: CostStore, actor: CostActor, id: string, to: "not_a_job_cost" | "void", note: string | null, audit: Audit): Promise<void> {
  const r = await reviewable(store, actor, id);
  if (r.status !== "needs_review") throw new CostError("not_waiting");
  if (!(await store.closeReceipt(id, to, actor.id, note))) throw new CostError("not_waiting");
  await audit(actor, {
    action: to === "void" ? "receipt.voided" : "receipt.not_a_job_cost", entityType: "cost_receipt", entityId: id,
    summary: `${to === "void" ? "Voided" : "Marked not a job cost"}: ${r.supplierName} invoice ${r.invoiceNumber} (${money(r.totalCents)})`,
    details: { note },
  });
}

async function managed(store: CostStore, actor: CostActor, id: string): Promise<ReceiptRow> {
  if (actor.role !== "admin" && actor.role !== "accounting") throw new CostError("forbidden");
  const r = await store.receipt(id);
  if (!r) throw new CostError("not_found");
  if (r.status !== "applied") throw new CostError("not_applied");
  return r;
}

/** Move an applied receipt to another job or trade, or split it differently. Admin and accounting only. */
export async function reallocate(store: CostStore, actor: CostActor, id: string, input: PartInput[], audit: Audit): Promise<void> {
  const r = await managed(store, actor, id);
  const jobs = await checkParts(store, actor, r.totalCents, input);
  if (!(await store.reallocate(id, toParts(r, input), actor.id, input.length > 1 ? "split" : "moved"))) {
    throw new CostError("bill_in_quickbooks", "This receipt's bill is already in QuickBooks. Void it and enter it again.");
  }
  await audit(actor, {
    action: input.length > 1 ? "cost.split" : "cost.moved", entityType: "cost_receipt", entityId: id,
    summary: `${input.length > 1 ? "Split" : "Moved"} ${r.supplierName} invoice ${r.invoiceNumber}: ${input.map((p, i) => `job ${jobs[i].jobNumber} ${p.division} ${money(p.totalCents)}`).join("; ")}`,
    details: { parts: input },
  });
}

/** Void an applied receipt and all of its costs. If its bill is already in QuickBooks, accounting is flagged to void it. */
export async function voidReceipt(store: CostStore, actor: CostActor, id: string, reason: string, audit: Audit): Promise<{ billFlagged: boolean }> {
  const r = await managed(store, actor, id);
  if (!reason.trim()) throw new CostError("reason_required");
  const out = await store.voidApplied(id, actor.id, reason.trim());
  if (!out.ok) throw new CostError("not_applied");
  await audit(actor, {
    action: "cost.voided", entityType: "cost_receipt", entityId: id,
    summary: `Voided ${r.supplierName} invoice ${r.invoiceNumber} (${money(r.totalCents)})${out.billFlagged ? "; its QuickBooks bill is flagged for accounting" : ""}`,
    details: { reason, billFlagged: out.billFlagged },
  });
  return { billFlagged: out.billFlagged };
}
