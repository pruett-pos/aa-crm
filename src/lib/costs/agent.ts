// The receipt agent: one pass over billing@. For each new message it reads the receipt, matches it to a job, and either
// applies it (only when certain) or puts it in the review queue. It labels the message in Gmail and records it in
// receipt_emails so it is never processed twice. It never deletes, sends or forwards mail (the mail client can't).
import type { ExtractResult, Extractor, ReceiptFile } from "../../integrations/anthropic/extract.ts";
import type { LabelKey, Message, MessageSummary } from "../../integrations/gmail/client.ts";
import { receiptTotalsAddUp, type Division } from "../rules.ts";
import { pickDivision } from "./division.ts";
import { decide, rankJobs, toSuggestions, type JobCandidate } from "./match.ts";
import type { Audit } from "./logic.ts";
import { SUPPLIERS, type CostKind, type CostStore, type NewReceipt, type ReceiptFields, type ReceiptLine, type Supplier } from "./types.ts";

/** What the agent needs from Gmail (the real client in src/integrations/gmail/client.ts, or a fake in tests). */
export interface MailSource {
  listUnprocessed(max: number): Promise<MessageSummary[]>;
  getMessage(id: string): Promise<Message>;
  getAttachment(messageId: string, attachmentId: string): Promise<Uint8Array>;
  ensureLabels(): Promise<Record<LabelKey, string>>;
  addLabel(messageId: string, labelId: string): Promise<void>;
}

export type EmailOutcome = "applied" | "needs_review" | "not_a_receipt" | "duplicate" | "error";
export type RunCounts = { messages: number; applied: number; needsReview: number; notReceipts: number; duplicates: number; errors: number };
export type RunRow = RunCounts & { id: string; trigger: "cron" | "manual"; status: string; startedAt: Date; finishedAt: Date | null; error: string | null };

export interface AgentStore {
  emailSeen(messageId: string): Promise<{ outcome: EmailOutcome; attempts: number; labelApplied: string | null } | null>;
  /** Insert or update the row for a message. An "error" outcome adds one to attempts. */
  recordEmail(e: { messageId: string; receivedAt: Date | null; from: string; subject: string; outcome: EmailOutcome; receiptId?: string | null; error?: string | null }): Promise<void>;
  setEmailLabel(messageId: string, label: string): Promise<void>;
  candidates(): Promise<JobCandidate[]>;
  /** SKU (upper case) -> trades it is on, among the job's selected scope lines (product or picked color SKU). */
  skuDivisions(jobId: string, skus: string[]): Promise<Map<string, Division[]>>;
  /** Null when another pass is still running (cron and "Check now" never overlap). */
  startRun(trigger: "cron" | "manual", userId: string | null, now: Date): Promise<string | null>;
  finishRun(id: string, status: "ok" | "warning" | "error", counts: RunCounts, error: string | null, now: Date): Promise<void>;
  latestRun(): Promise<RunRow | null>;
}

export const MAX_ATTEMPTS = 3;
const FILE_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/gif", "image/webp"]);
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const LABEL_FOR: Record<Exclude<EmailOutcome, "error">, LabelKey> = { applied: "applied", duplicate: "applied", needs_review: "review", not_a_receipt: "notReceipt" };

export type AgentDeps = { mail: MailSource; extract: Extractor; costs: CostStore; agent: AgentStore; audit: Audit; now?: () => Date };
export type RunResult = { status: "busy" } | { status: "ok" | "warning" | "error"; counts: RunCounts; runId: string };

const isSupplier = (s: string): s is Supplier => (SUPPLIERS as readonly string[]).includes(s);
const empty = (): RunCounts => ({ messages: 0, applied: 0, needsReview: 0, notReceipts: 0, duplicates: 0, errors: 0 });

async function loadFiles(mail: MailSource, m: Message): Promise<ReceiptFile[]> {
  const files: ReceiptFile[] = [];
  for (const a of m.attachments) {
    if (!FILE_TYPES.has(a.mime) || a.size > MAX_ATTACHMENT_BYTES) continue;
    files.push({ name: a.filename, mime: a.mime, data: await mail.getAttachment(m.id, a.attachmentId) });
    if (files.length >= 5) break;
  }
  return files;
}

/** A receipt the agent could not read at all still goes to the queue, so a person sees the email and its file. */
function unreadable(m: Message, files: ReceiptFile[], why: string): NewReceipt {
  return {
    supplier: "other", supplierName: (m.from.replace(/<.*>/, "").trim() || m.from || "Unknown sender").slice(0, 120),
    invoiceNumber: `EMAIL-${m.id.slice(-10)}`, invoiceDate: null, poNumber: null, jobReference: null, shipTo: null, customerName: null,
    subtotalCents: 0, taxCents: 0, totalCents: 0, kindHint: null, source: "email", file: files[0] ? { data: files[0].data, mime: files[0].mime, name: files[0].name } : null,
    emailMessageId: m.id, suggestedDivision: null, matchConfidence: 0, matchReason: `The agent could not read this email (${why}). Enter the fields from the receipt.`,
    suggestions: [], extraction: null, createdBy: null, lines: [],
  };
}

type Handled = { outcome: Exclude<EmailOutcome, "error">; receiptId: string | null } | { outcome: "error"; error: string };

async function handle(deps: AgentDeps, m: Message, attempts: number): Promise<Handled> {
  const files = await loadFiles(deps.mail, m);
  const ext: ExtractResult = await deps.extract({ from: m.from, subject: m.subject, date: m.date, text: m.text, files });
  if (!ext.ok) {
    if (attempts + 1 < MAX_ATTEMPTS) return { outcome: "error", error: `${ext.reason}: ${ext.detail}` };
    return save(deps, unreadable(m, files, `${ext.reason} after ${MAX_ATTEMPTS} tries`), []);
  }
  const x = ext.data;
  if (!x.is_receipt) return { outcome: "not_a_receipt", receiptId: null };

  const lines: ReceiptLine[] = x.lines.map((l) => ({ sku: l.sku, description: l.description.slice(0, 300), quantity: l.quantity, unit: l.unit, unitCostCents: l.unit_cost_cents, amountCents: l.amount_cents }));
  const fields: ReceiptFields = {
    supplier: isSupplier(x.supplier) ? x.supplier : "other", supplierName: (x.supplier_name || x.supplier).slice(0, 120),
    invoiceNumber: (x.invoice_number?.trim() || `EMAIL-${m.id.slice(-10)}`).slice(0, 60),
    invoiceDate: x.invoice_date && /^\d{4}-\d{2}-\d{2}$/.test(x.invoice_date) ? x.invoice_date : null,
    poNumber: x.po_number?.slice(0, 60) ?? null, jobReference: x.job_reference?.slice(0, 120) ?? null, shipTo: x.ship_to?.slice(0, 200) ?? null,
    customerName: x.customer_name?.slice(0, 120) ?? null,
    subtotalCents: x.subtotal_cents ?? (x.total_cents ?? 0) - (x.tax_cents ?? 0), taxCents: x.tax_cents ?? 0, totalCents: x.total_cents ?? 0, kindHint: x.kind as CostKind,
  };
  const dup = await deps.costs.findReceipt(fields.supplier, fields.invoiceNumber);
  if (dup) return { outcome: "duplicate", receiptId: dup.id };

  const ranked = rankJobs(fields, await deps.agent.candidates());
  const top = ranked[0]?.job ?? null;
  const division = top ? pickDivision(top.divisions, lines.flatMap((l) => (l.sku ? [l.sku] : [])), await deps.agent.skuDivisions(top.jobId, lines.flatMap((l) => (l.sku ? [l.sku.toUpperCase()] : [])))) : null;
  const totalsOk = x.total_cents !== null && x.subtotal_cents !== null && receiptTotalsAddUp({ ...fields, lineAmountsCents: lines.map((l) => l.amountCents) });
  const d = decide({ ranked, totalsOk, division, containsInstructions: x.contains_instructions, hasInvoiceNumber: !!x.invoice_number?.trim() });

  const receipt: NewReceipt = {
    ...fields, source: "email", file: files[0] ? { data: files[0].data, mime: files[0].mime, name: files[0].name } : null, emailMessageId: m.id,
    suggestedDivision: d.apply ? d.division : division, matchConfidence: d.confidence, matchReason: d.reason + (x.notes ? ` Note: ${x.notes.slice(0, 300)}` : ""),
    suggestions: toSuggestions(ranked), extraction: { model: ext.model, ...x }, createdBy: null, lines,
  };
  const parts = d.apply ? [{ jobId: d.job.jobId, division: d.division, kind: fields.kindHint ?? "material", subtotalCents: fields.subtotalCents, taxCents: fields.taxCents, totalCents: fields.totalCents }] : [];
  const out = await save(deps, receipt, parts);
  if (out.outcome === "applied" && d.apply) {
    await deps.audit(null, {
      action: "cost.applied", entityType: "cost_receipt", entityId: out.receiptId,
      summary: `Receipt agent applied ${fields.supplierName} invoice ${fields.invoiceNumber} ($${(fields.totalCents / 100).toFixed(2)}) to job ${d.job.jobNumber}, ${d.division}`,
      details: { confidence: d.confidence, reason: d.reason, messageId: m.id },
    });
  }
  return out;
}

async function save(deps: AgentDeps, r: NewReceipt, parts: Parameters<CostStore["createReceipt"]>[1]): Promise<Handled> {
  const res = await deps.costs.createReceipt(r, parts, null);
  if (!res.ok) return { outcome: "duplicate", receiptId: res.existingId };
  return { outcome: parts.length ? "applied" : "needs_review", receiptId: res.receiptId };
}

/** One pass over the inbox: at most `limit` messages. */
export async function runReceiptAgent(deps: AgentDeps, opts: { trigger: "cron" | "manual"; userId: string | null; limit: number }): Promise<RunResult> {
  const now = deps.now ?? (() => new Date());
  const runId = await deps.agent.startRun(opts.trigger, opts.userId, now());
  if (!runId) return { status: "busy" };
  const counts = empty();
  try {
    const labels = await deps.mail.ensureLabels();
    for (const { id } of await deps.mail.listUnprocessed(opts.limit)) {
      const seen = await deps.agent.emailSeen(id);
      if (seen && seen.outcome !== "error") {
        // Already handled; only the Gmail label is missing (it failed last time). Put it on, process nothing again.
        const key = LABEL_FOR[seen.outcome];
        await deps.mail.addLabel(id, labels[key]).then(() => deps.agent.setEmailLabel(id, key)).catch(() => {});
        continue;
      }
      counts.messages++;
      let m: Message | null = null;
      let result: Handled;
      try {
        m = await deps.mail.getMessage(id);
        result = await handle(deps, m, seen?.attempts ?? 0);
      } catch (e) {
        const error = e instanceof Error ? e.message.slice(0, 300) : "error";
        result = { outcome: "error", error };
        // Out of tries: stop retrying, so a broken email can't hold a slot in every pass. With the message in hand it
        // goes to the review queue as unreadable; if Gmail would not even return it, it gets the "Needs review" label
        // in Gmail (the error stays in receipt_emails and the run shows a warning).
        if ((seen?.attempts ?? 0) + 1 >= MAX_ATTEMPTS) {
          if (m) result = await save(deps, unreadable(m, [], `${error} after ${MAX_ATTEMPTS} tries`), []).catch(() => result);
          else await deps.mail.addLabel(id, labels.review).then(() => deps.agent.setEmailLabel(id, "review")).catch(() => {});
        }
      }
      await deps.agent.recordEmail({
        messageId: id, receivedAt: m?.receivedAt ?? null, from: m?.from ?? "", subject: m?.subject ?? "", outcome: result.outcome,
        receiptId: result.outcome === "error" ? null : result.receiptId, error: result.outcome === "error" ? result.error : null,
      });
      if (result.outcome === "error") { counts.errors++; continue; }
      const key = LABEL_FOR[result.outcome];
      await deps.mail.addLabel(id, labels[key]).then(() => deps.agent.setEmailLabel(id, key)).catch(() => {});
      if (result.outcome === "applied") counts.applied++;
      else if (result.outcome === "needs_review") counts.needsReview++;
      else if (result.outcome === "not_a_receipt") counts.notReceipts++;
      else counts.duplicates++;
    }
    const status = counts.errors > 0 ? "warning" : "ok";
    await deps.agent.finishRun(runId, status, counts, null, now());
    return { status, counts, runId };
  } catch (e) {
    const msg = e instanceof Error ? e.message.slice(0, 300) : "error";
    await deps.agent.finishRun(runId, "error", counts, msg, now());
    return { status: "error", counts, runId };
  }
}
