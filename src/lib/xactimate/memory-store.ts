import { randomUUID } from "node:crypto";
import type { Division } from "../rules.ts";
import type { Product } from "../scopes/types.ts";
import type { ApplyWrite, LaborRate, StoredEstimate, XactJob, XactimateStore } from "./store.ts";
import type { Mapping, SectionTrade } from "./types.ts";

type MemScope = { jobId: string; division: Division; tier: string; pricing: "margin" | "carrier"; items: unknown[]; saleCents: number; costCents: number; title: string };

/** In-memory store for tests. Not used by the app. */
export class MemoryXactimateStore implements XactimateStore {
  jobs = new Map<string, XactJob>();
  estimates: StoredEstimate[] = [];
  pdfs = new Map<string, Uint8Array>();
  mappings = new Map<string, Mapping & { updatedAt: Date }>();
  sectionTrades = new Map<string, Division>([["roof", "roofing"], ["debris removal", "roofing"], ["gutters", "gutters"]]);
  products: Product[] = [];
  labor: LaborRate[] = [];
  scopes: MemScope[] = [];
  claims = new Map<string, Record<string, unknown>>();
  supplements: (ApplyWrite["supplement"] & { jobId: string; estimateId: string })[] = [];
  applied: ApplyWrite[] = [];

  async getJob(jobId: string) { return this.jobs.get(jobId) ?? null; }
  async createImport({ jobId, userId, pdf, parsed }: Parameters<XactimateStore["createImport"]>[0]) {
    void userId;
    const id = randomUUID();
    const e: StoredEstimate = {
      id, jobId, documentId: randomUUID(), revision: this.estimates.filter((x) => x.jobId === jobId).length + 1, status: "draft",
      estimateName: parsed.estimateName, priceList: parsed.priceList, claimNumber: parsed.claimNumber, summary: { ...parsed.summary },
      problems: parsed.problems, importedAt: new Date(), appliedAt: null,
      lines: parsed.lines.map((l, i) => ({
        id: randomUUID(), sortOrder: i, lineNo: l.lineNo, section: l.section, description: l.description, quantity: l.quantity, unit: l.unit,
        unitPriceCents: l.unitPriceCents, taxCents: l.taxCents, opCents: l.opCents, rcvCents: l.rcvCents,
        depreciationCents: l.depreciationCents, acvCents: l.acvCents, note: l.note, problems: l.problems,
      })),
    };
    this.estimates.push(e);
    this.pdfs.set(id, pdf);
    return structuredClone(e);
  }
  async getEstimate(jobId: string, id: string) {
    const e = this.estimates.find((x) => x.id === id && x.jobId === jobId);
    return e ? structuredClone(e) : null;
  }
  async listEstimates(jobId: string) {
    return this.estimates.filter((e) => e.jobId === jobId).sort((a, b) => b.revision - a.revision)
      .map((e) => ({ id: e.id, revision: e.revision, status: e.status, estimateName: e.estimateName, rcvCents: e.summary.rcvCents, importedAt: e.importedAt }));
  }
  async latestApplied(jobId: string) {
    const e = this.estimates.filter((x) => x.jobId === jobId && x.status === "applied").sort((a, b) => b.revision - a.revision)[0];
    return e ? structuredClone(e) : null;
  }
  async getPdf(jobId: string, id: string) {
    return this.estimates.some((x) => x.id === id && x.jobId === jobId) ? this.pdfs.get(id) ?? null : null;
  }
  async listMappings() { return [...this.mappings.values()].map((m) => structuredClone(m)); }
  async saveMapping(m: Mapping) { this.mappings.set(m.matchKey, { ...structuredClone(m), updatedAt: new Date() }); }
  async deleteMapping(key: string) { return this.mappings.delete(key); }
  async listSectionTrades(): Promise<SectionTrade[]> { return [...this.sectionTrades].map(([matchKey, division]) => ({ matchKey, division })); }
  async listProducts() { return this.products; }
  async laborRates() { return this.labor; }
  async listJobScopes(jobId: string) {
    return this.scopes.filter((s) => s.jobId === jobId).map((s) => ({ division: s.division, tier: s.tier, pricing: s.pricing, hasLines: s.items.length > 0 }));
  }
  async apply(a: ApplyWrite) {
    const e = this.estimates.find((x) => x.id === a.estimateId && x.jobId === a.jobId);
    if (!e || e.status !== "draft") throw new Error("xactimate_not_draft");
    e.status = "applied"; e.appliedAt = new Date(); e.estimateName = a.estimateName; e.claimNumber = a.claimNumber; e.summary = { ...a.summary };
    e.lines = a.lines.map((l, i) => ({ ...l, id: randomUUID(), sortOrder: i, problems: [] }));
    this.claims.set(a.jobId, { ...(this.claims.get(a.jobId) ?? {}), rcvCents: a.summary.rcvCents, acvCents: a.summary.acvCents, depreciationCents: a.summary.depreciationCents, deductibleCents: a.summary.deductibleCents, ...(a.claimNumber ? { claimNumber: a.claimNumber } : {}) });
    this.scopes = this.scopes.filter((s) => !(s.jobId === a.jobId && s.pricing === "carrier" && a.removeCarrierDivisions.includes(s.division)));
    for (const s of a.scopes ?? []) {
      this.scopes = this.scopes.filter((x) => !(x.jobId === a.jobId && x.division === s.division && x.tier === s.tier));
      this.scopes.push({ jobId: a.jobId, division: s.division, tier: s.tier, pricing: "carrier", items: s.items, saleCents: s.saleCents, costCents: s.costCents, title: s.title });
    }
    for (const m of a.mappings) this.mappings.set(m.matchKey, { ...structuredClone(m), updatedAt: new Date() });
    for (const t of a.sectionTrades) this.sectionTrades.set(t.matchKey, t.division);
    if (a.supplement) this.supplements.push({ ...a.supplement, jobId: a.jobId, estimateId: a.estimateId });
    this.applied.push(a);
  }
}
