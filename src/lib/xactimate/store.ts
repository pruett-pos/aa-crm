import type { Division, XactimateSummary } from "../rules.ts";
import type { JobAccess, Product } from "../scopes/types.ts";
import type { CarrierScope } from "./carrier-scope.ts";
import type { EstimateDiff, Mapping, ParsedEstimate, ParseProblem, ReviewedLine, SectionTrade } from "./types.ts";

export type XactJob = { access: JobAccess; jobType: string; contractSigned: boolean; claimNumber: string | null };

export type StoredLine = {
  id: string; sortOrder: number; lineNo: number | null; section: string; description: string;
  quantity: number | null; unit: string | null; unitPriceCents: number | null; taxCents: number | null; opCents: number | null;
  rcvCents: number | null; depreciationCents: number | null; acvCents: number | null; note: string | null; problems: ParseProblem[];
};
export type StoredEstimate = {
  id: string; jobId: string; documentId: string; revision: number; status: "draft" | "applied" | "discarded";
  estimateName: string | null; priceList: string | null; claimNumber: string | null;
  summary: XactimateSummary; problems: ParseProblem[]; lines: StoredLine[]; importedAt: Date; appliedAt: Date | null;
};
export type EstimateListItem = { id: string; revision: number; status: StoredEstimate["status"]; estimateName: string | null; rcvCents: number | null; importedAt: Date };
export type LaborRate = { description: string; unit: string; unitCostCents: number };

export type ApplyWrite = {
  jobId: string; estimateId: string; userId: string;
  estimateName: string; claimNumber: string | null; summary: XactimateSummary; lines: ReviewedLine[];
  /** Null when the contract is signed: the scope stays as signed and only the claim and supplement are recorded. */
  scopes: CarrierScope[] | null;
  /** Carrier scopes of trades no longer in the estimate (removed). */
  removeCarrierDivisions: Division[];
  mappings: Mapping[];
  sectionTrades: SectionTrade[];
  supplement: { description: string; amountCents: number; diff: EstimateDiff } | null;
};

export interface XactimateStore {
  getJob(jobId: string): Promise<XactJob | null>;
  /** Store the PDF (documents, kind 'xactimate') and the parsed estimate as a draft with the next revision number. */
  createImport(a: { jobId: string; userId: string; fileName: string; pdf: Uint8Array; parsed: ParsedEstimate }): Promise<StoredEstimate>;
  getEstimate(jobId: string, estimateId: string): Promise<StoredEstimate | null>;
  /** This job's imports, newest first (no lines). */
  listEstimates(jobId: string): Promise<EstimateListItem[]>;
  /** The newest applied estimate of this job. */
  latestApplied(jobId: string): Promise<StoredEstimate | null>;
  getPdf(jobId: string, estimateId: string): Promise<Uint8Array | null>;
  listMappings(): Promise<(Mapping & { updatedAt: Date })[]>;
  saveMapping(m: Mapping, userId: string): Promise<void>;
  deleteMapping(matchKey: string): Promise<boolean>;
  listSectionTrades(): Promise<SectionTrade[]>;
  listProducts(): Promise<Product[]>;
  /** Labor items and their sub pay rates, from the company scope templates. */
  laborRates(): Promise<LaborRate[]>;
  /** Packages of this job (division, tier, pricing, whether it has lines, selected). */
  listJobScopes(jobId: string): Promise<{ division: Division; tier: string; pricing: "margin" | "carrier"; hasLines: boolean }[]>;
  /** Everything in one transaction. */
  apply(a: ApplyWrite): Promise<void>;
}
