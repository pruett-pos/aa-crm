// Import an Xactimate estimate on an insurance job: upload -> review -> apply (scope, claim, supplement).
// Roles: admin, or the job's own estimator (the people who build scopes), on insurance jobs only. Settings: admin only.
import { recordAudit, type AuditActor } from "../audit/index.ts";
import type { AuthUser } from "../auth/store.ts";
import type { Division, XactimateSummary } from "../rules.ts";
import { canWriteScopes } from "../scopes/service.ts";
import type { Product } from "../scopes/types.ts";
import { buildCarrierScopes } from "./carrier-scope.ts";
import { checkEstimate } from "./checks.ts";
import { diffEstimates, diffSummary } from "./diff.ts";
import { extractRows } from "./extract.ts";
import { MappingError, mappingProblem, matchKey } from "./mapping.ts";
import { parseEstimate } from "./parse.ts";
import type { LaborRate, StoredEstimate, XactimateStore } from "./store.ts";
import type { CheckResult, EstimateDiff, Mapping, MappingItem, ReviewedLine } from "./types.ts";

export class XactimateError extends Error {
  code: string;
  constructor(code: string, message?: string) {
    super(message ?? code);
    this.code = code;
  }
}

export type XactDeps = {
  store: XactimateStore;
  /** Choosing a package is undone when that package is replaced (and any unsigned contract is cancelled). */
  clearSelectionIfSelected(jobId: string, division: Division, tier: "good"): Promise<void>;
  audit?: (actor: AuditActor, entry: Parameters<typeof recordAudit>[1]) => Promise<void>;
};

export const MAX_PDF_BYTES = 15 * 1024 * 1024;

async function writableInsuranceJob(d: XactDeps, user: AuthUser, jobId: string) {
  const job = await d.store.getJob(jobId);
  if (!job) throw new XactimateError("not_found");
  if (!canWriteScopes(user, job.access)) throw new XactimateError("forbidden");
  if (job.jobType !== "insurance") throw new XactimateError("not_insurance", "Xactimate estimates can be imported on insurance jobs only");
  return job;
}

const audit = (d: XactDeps, user: AuthUser, entry: Parameters<typeof recordAudit>[1]) =>
  (d.audit ?? ((a, e) => recordAudit(a, e)))({ id: user.id, email: user.email }, entry);

// ---------- Upload ----------
export async function importEstimate(d: XactDeps, user: AuthUser, a: { jobId: string; fileName: string; bytes: Uint8Array }): Promise<StoredEstimate> {
  await writableInsuranceJob(d, user, a.jobId);
  if (a.bytes.byteLength === 0) throw new XactimateError("empty_file", "The file is empty");
  if (a.bytes.byteLength > MAX_PDF_BYTES) throw new XactimateError("too_large", "The PDF is larger than 15 MB");
  if (new TextDecoder().decode(a.bytes.subarray(0, 5)) !== "%PDF-") throw new XactimateError("not_pdf", "That file is not a PDF");
  let rows;
  try {
    rows = await extractRows(a.bytes);
  } catch {
    throw new XactimateError("unreadable_pdf", "The PDF could not be read. Export it from Xactimate again and retry.");
  }
  const parsed = parseEstimate(rows);
  if (parsed.lines.length === 0) throw new XactimateError("no_lines", "No Xactimate line items were found in this PDF");
  const fileName = a.fileName.replace(/[^\w .&()-]+/g, "_").slice(0, 120) || "estimate.pdf";
  const est = await d.store.createImport({ jobId: a.jobId, userId: user.id, fileName, pdf: a.bytes, parsed });
  await audit(d, user, {
    action: "xactimate.imported", entityType: "job", entityId: a.jobId,
    summary: `Imported Xactimate estimate (revision ${est.revision}, ${parsed.lines.length} lines)`,
    details: { estimateId: est.id, revision: est.revision },
  });
  return est;
}

/** The import panel on the scope page: only for the people who can import (it links to review screens with costs). */
export async function listForJob(d: XactDeps, user: AuthUser, jobId: string) {
  const job = await d.store.getJob(jobId);
  if (!job || job.jobType !== "insurance" || !canWriteScopes(user, job.access)) return null;
  return d.store.listEstimates(jobId);
}

// ---------- Review ----------
export type LineSuggestion = { matchKey: string; mapping: Mapping | null };
export type ReviewData = {
  estimate: StoredEstimate;
  check: CheckResult;
  /** Per line (same order): the remembered mapping, if any. */
  suggestions: LineSuggestion[];
  /** Per section: the remembered trade if it is on this job, else the job's first trade. */
  sections: { name: string; matchKey: string; division: Division; remembered: boolean }[];
  jobDivisions: Division[];
  products: Product[];
  laborRates: LaborRate[];
  /** What changed since the last applied estimate (a supplement), or null for the first import. */
  diff: EstimateDiff | null;
  /** The last applied estimate's lines, so the screen can compare as lines are fixed. */
  previousLines: { section: string; description: string; quantity: number; unit: string; unitPriceCents: number; rcvCents: number }[] | null;
  previousRevision: number | null;
  contractSigned: boolean;
  /** Trades whose Good package was built by hand and would be replaced. */
  replacesHandBuilt: Division[];
  /** The claim number on the job differs from the one on this PDF. */
  claimNumberMismatch: { job: string; pdf: string } | null;
  /** Admins update the remembered mappings; an estimator's choices are remembered only for lines with none yet. */
  canEditMappings: boolean;
};

const reviewedFromStored = (l: StoredEstimate["lines"][number]) => l;
const complete = (l: StoredEstimate["lines"][number]): ReviewedLine | null =>
  l.quantity === null || !l.unit || l.unitPriceCents === null || l.taxCents === null || l.opCents === null || l.rcvCents === null || l.depreciationCents === null || l.acvCents === null
    ? null
    : { lineNo: l.lineNo, section: l.section, description: l.description, quantity: l.quantity, unit: l.unit, unitPriceCents: l.unitPriceCents, taxCents: l.taxCents, opCents: l.opCents, rcvCents: l.rcvCents, depreciationCents: l.depreciationCents, acvCents: l.acvCents, note: l.note };

export async function loadReview(d: XactDeps, user: AuthUser, jobId: string, estimateId: string): Promise<ReviewData> {
  const job = await writableInsuranceJob(d, user, jobId);
  const estimate = await d.store.getEstimate(jobId, estimateId);
  if (!estimate) throw new XactimateError("not_found");
  const [mappings, trades, products, laborRates, previous, scopes] = await Promise.all([
    d.store.listMappings(), d.store.listSectionTrades(), d.store.listProducts(), d.store.laborRates(),
    d.store.latestApplied(jobId), d.store.listJobScopes(jobId),
  ]);
  const byKey = new Map(mappings.map((m) => [m.matchKey, m]));
  const tradeByKey = new Map(trades.map((t) => [t.matchKey, t.division]));
  const divisions = job.access.divisions;
  const fallback: Division = divisions.includes("roofing") ? "roofing" : divisions[0];
  const sectionNames = [...new Set(estimate.lines.map((l) => l.section))];
  const sections = sectionNames.map((name) => {
    const key = matchKey(name);
    const remembered = tradeByKey.get(key);
    const ok = remembered && divisions.includes(remembered);
    return { name, matchKey: key, division: ok ? remembered! : fallback, remembered: !!ok };
  });
  const prev = previous && previous.id !== estimate.id ? previous : null;
  const asDiffLines = (e: StoredEstimate) => e.lines.flatMap((l) => { const c = complete(l); return c ? [c] : []; });
  const targetDivisions = new Set(sections.map((s) => s.division));
  const usedProductIds = new Set(mappings.flatMap((m) => m.items.flatMap((i) => (i.kind === "material" ? [i.productId] : []))));
  return {
    estimate,
    check: checkEstimate(estimate.lines.map(reviewedFromStored), estimate.summary),
    suggestions: estimate.lines.map((l) => { const k = matchKey(l.description); return { matchKey: k, mapping: byKey.get(k) ?? null }; }),
    sections, jobDivisions: divisions,
    products: products.filter((p) => usedProductIds.has(p.id)),
    laborRates,
    diff: prev ? diffEstimates(asDiffLines(prev), asDiffLines(estimate)) : null,
    previousLines: prev ? asDiffLines(prev).map((l) => ({ section: l.section, description: l.description, quantity: l.quantity, unit: l.unit, unitPriceCents: l.unitPriceCents, rcvCents: l.rcvCents })) : null,
    previousRevision: prev?.revision ?? null,
    contractSigned: job.contractSigned,
    replacesHandBuilt: scopes.filter((s) => s.tier === "good" && s.pricing === "margin" && s.hasLines && targetDivisions.has(s.division)).map((s) => s.division),
    claimNumberMismatch: job.claimNumber && estimate.claimNumber && job.claimNumber !== estimate.claimNumber ? { job: job.claimNumber, pdf: estimate.claimNumber } : null,
    canEditMappings: user.role === "admin",
  };
}

// ---------- Apply ----------
export type ApplyInput = {
  estimateName: string;
  claimNumber: string | null;
  summary: XactimateSummary;
  /** Every line, in order, with every number (fixed by hand where the PDF could not be read). */
  lines: ReviewedLine[];
  /** By line match key. Lines left out use the remembered mapping. */
  mappings: { matchKey: string; items: MappingItem[]; noCost: boolean }[];
  /** By section match key. */
  sectionTrades: { matchKey: string; division: Division }[];
  /** The person checked the flagged numbers against the PDF and accepts them as printed. */
  acknowledgeMismatches: boolean;
  /** Replace a hand-built Good package of the same trade. */
  replaceHandBuilt: boolean;
};

export type ApplyResult = { scopesReplaced: Division[]; scopesRemoved: Division[]; supplement: { description: string; amountCents: number } | null; scopeLocked: boolean };

export async function applyEstimate(d: XactDeps, user: AuthUser, jobId: string, estimateId: string, input: ApplyInput): Promise<ApplyResult> {
  const job = await writableInsuranceJob(d, user, jobId);
  const est = await d.store.getEstimate(jobId, estimateId);
  if (!est) throw new XactimateError("not_found");
  if (est.status !== "draft") throw new XactimateError("already_applied", "This estimate was already applied. Import the PDF again to redo it.");
  if (input.lines.length !== est.lines.length) throw new XactimateError("invalid_lines", "Every line of the estimate must be sent back");
  if (!input.estimateName.trim()) throw new XactimateError("invalid_name", "Enter the estimate name");

  const check = checkEstimate(input.lines, input.summary);
  if (check.unreadableLines.length) throw new XactimateError("unreadable", `Fill in the numbers of line ${check.unreadableLines.map((i) => i + 1).join(", ")}`);
  if (check.missingSummary.length) throw new XactimateError("unreadable", "Fill in the summary amounts from the PDF");
  if ((check.lineMismatches.length || check.summaryMismatches.length) && !input.acknowledgeMismatches) {
    throw new XactimateError("mismatch", "Some numbers do not add up. Check them against the PDF and confirm before applying.");
  }

  const previous = await d.store.latestApplied(jobId);
  if (job.contractSigned && !previous) throw new XactimateError("contract_signed", "This job has a signed contract");

  // Section -> trade
  const divisions = job.access.divisions;
  const tradeChoice = new Map(input.sectionTrades.map((t) => [t.matchKey, t.division]));
  for (const [k, div] of tradeChoice) if (!divisions.includes(div)) throw new XactimateError("invalid_trade", `${k}: that trade isn't on this job`);

  // Line -> cost mapping: the person's choice, else the remembered one.
  const [stored, productList] = await Promise.all([d.store.listMappings(), d.store.listProducts()]);
  const remembered = new Map(stored.map((m) => [m.matchKey, m]));
  const products = new Map(productList.map((p) => [p.id, p]));
  const sent = new Map(input.mappings.map((m) => [m.matchKey, m]));
  const effective = new Map<string, Mapping>();
  const toSave: Mapping[] = [];
  for (const l of input.lines) {
    const key = matchKey(l.description);
    if (effective.has(key)) continue;
    const old = remembered.get(key);
    const mine = sent.get(key);
    const usedBefore = (pid: string) => !!old?.items.some((i) => i.kind === "material" && i.productId === pid);
    if (mine) {
      const problem = mappingProblem(mine.items, mine.noCost, products, (pid) => !usedBefore(pid));
      if (problem) throw new XactimateError("invalid_mapping", `${l.description}: ${problem}`);
      const m: Mapping = { matchKey: key, description: l.description, unit: l.unit, items: mine.items, noCost: mine.noCost };
      effective.set(key, m);
      if (!old || user.role === "admin") toSave.push(m);
    } else if (old) {
      effective.set(key, old);
    } else {
      throw new XactimateError("unmapped", `Map "${l.description}" to A&A's cost (or mark it as no A&A cost)`);
    }
  }

  const sectionTrades = [...new Set(input.lines.map((l) => matchKey(l.section)))].map((k) => {
    const div = tradeChoice.get(k);
    if (!div) throw new XactimateError("invalid_trade", "Choose a trade for every section");
    return { matchKey: k, division: div };
  });

  let scopes = null;
  try {
    scopes = buildCarrierScopes({
      title: input.estimateName, lines: input.lines, sectionTrades: new Map(sectionTrades.map((s) => [s.matchKey, s.division])),
      mappings: effective, products, jobDivisions: divisions,
    });
  } catch (e) {
    if (e instanceof MappingError) throw new XactimateError("invalid_mapping", e.message);
    throw e;
  }

  const jobScopes = await d.store.listJobScopes(jobId);
  const newDivisions = new Set(scopes.map((s) => s.division));
  const handBuilt = jobScopes.filter((s) => s.tier === "good" && s.pricing === "margin" && s.hasLines && newDivisions.has(s.division));
  if (handBuilt.length && !input.replaceHandBuilt && !job.contractSigned) {
    throw new XactimateError("would_replace", `This replaces the Good package you built for ${handBuilt.map((s) => s.division).join(", ")}. Confirm to replace it.`);
  }
  const removeCarrierDivisions = jobScopes.filter((s) => s.pricing === "carrier" && !newDivisions.has(s.division)).map((s) => s.division);

  const diff = previous ? diffEstimates(previous.lines.flatMap((l) => { const c = complete(l); return c ? [c] : []; }), input.lines) : null;
  const supplement = diff ? { description: diffSummary(est.revision, diff), amountCents: diff.rcvDiffCents, diff } : null;
  const scopeLocked = job.contractSigned;

  // A trade dropped from the estimate loses its carrier package: undo its selection first so the job's totals follow.
  if (!scopeLocked) for (const div of removeCarrierDivisions) await d.clearSelectionIfSelected(jobId, div, "good");
  await d.store.apply({
    jobId, estimateId, userId: user.id, estimateName: input.estimateName.trim(), claimNumber: input.claimNumber?.trim() || null,
    summary: input.summary, lines: input.lines,
    scopes: scopeLocked ? null : scopes, removeCarrierDivisions: scopeLocked ? [] : removeCarrierDivisions,
    mappings: toSave, sectionTrades, supplement,
  });
  // A replaced package is no longer what the customer chose (same rule as editing a package by hand).
  if (!scopeLocked) for (const div of newDivisions) await d.clearSelectionIfSelected(jobId, div, "good");
  await audit(d, user, {
    action: "xactimate.applied", entityType: "job", entityId: jobId,
    summary: supplement ? supplement.description : `Applied Xactimate estimate revision ${est.revision} to the insurance scope`,
    details: { estimateId, revision: est.revision, rcvCents: input.summary.rcvCents, mappingsSaved: toSave.length, scopeLocked },
  });
  return {
    scopesReplaced: scopeLocked ? [] : [...newDivisions], scopesRemoved: scopeLocked ? [] : removeCarrierDivisions,
    supplement: supplement ? { description: supplement.description, amountCents: supplement.amountCents } : null, scopeLocked,
  };
}

// ---------- Settings: the mapping table (admin only) ----------
export function canManageMappings(user: AuthUser): boolean {
  return user.role === "admin";
}

export async function saveMappingAsAdmin(d: XactDeps, user: AuthUser, m: { description: string; unit: string | null; items: MappingItem[]; noCost: boolean }): Promise<Mapping> {
  if (!canManageMappings(user)) throw new XactimateError("forbidden");
  const description = m.description.trim();
  if (!description || description.length > 300) throw new XactimateError("invalid_mapping", "Enter the Xactimate description");
  const products = new Map((await d.store.listProducts()).map((p) => [p.id, p]));
  const key = matchKey(description);
  const old = (await d.store.listMappings()).find((x) => x.matchKey === key);
  const problem = mappingProblem(m.items, m.noCost, products, (pid) => !old?.items.some((i) => i.kind === "material" && i.productId === pid));
  if (problem) throw new XactimateError("invalid_mapping", problem);
  const saved: Mapping = { matchKey: key, description, unit: m.unit, items: m.items, noCost: m.noCost };
  await d.store.saveMapping(saved, user.id);
  await audit(d, user, { action: "settings.xactimate_mapping_saved", entityType: "xactimate_mapping", entityId: key, summary: `Saved the Xactimate mapping for "${description}"` });
  return saved;
}

export async function deleteMappingAsAdmin(d: XactDeps, user: AuthUser, key: string): Promise<void> {
  if (!canManageMappings(user)) throw new XactimateError("forbidden");
  if (!(await d.store.deleteMapping(key))) throw new XactimateError("not_found");
  await audit(d, user, { action: "settings.xactimate_mapping_deleted", entityType: "xactimate_mapping", entityId: key, summary: `Deleted the Xactimate mapping "${key}"` });
}

/** Who may download the original PDF: the scope's writers, plus accounting and admin (they chase the carrier). */
export async function canReadEstimatePdf(d: XactDeps, user: AuthUser, jobId: string): Promise<boolean> {
  const job = await d.store.getJob(jobId);
  if (!job) return false;
  return canWriteScopes(user, job.access) || user.role === "accounting";
}
