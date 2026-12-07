import type { Division, Stage } from "../rules.ts";
import type { AutoSpec } from "../estimating/templates.ts";

export const TIERS = ["good", "better", "best"] as const;
export type Tier = (typeof TIERS)[number];
/**
 * "carrier": a customer line of an insurance scope as the carrier priced it (imported Xactimate estimate). It has a price
 * and no cost; that scope's A&A cost is on its material and labor lines, which have no price.
 */
export type LineKind = "material" | "labor" | "misc" | "carrier";

export type Product = {
  id: string;
  sku: string;
  name: string;
  unit: string;
  retailCents: number;
  specialOrder: boolean;
  /** Pruett's price at our level, set by the nightly sync; null/absent for hand-entered products. */
  costCents?: number | null;
  /** False once Pruett stops listing it. Inactive products stay on existing scopes but cannot be picked for new lines. */
  active?: boolean;
  source?: "manual" | "pruett";
  /** Search fields from the Pruett feed; absent where a store does not load them. */
  vendorSku?: string | null;
  category?: string | null;
  vendor?: string | null;
  description2?: string | null;
  /** The product family (one product in several colors) this SKU is one color of; null/absent = none. */
  familyId?: string | null;
};

/**
 * A product family as scope pricing sees it: one product in several colors. `costCents` = the highest active member's
 * cost (rules.ts familyUnitCostCents); `usable` = active and at least one active member.
 */
export type FamilyEntry = {
  id: string;
  name: string;
  unit: string;
  costCents: number | null;
  usable: boolean;
  specialOrder: boolean;
  /** The active colors (SKUs) to pick from after signing. */
  members: { id: string; sku: string; name: string }[];
};

/** What the estimator sends. Prices are never accepted from the client. */
export type ScopeInput = {
  division: Division;          // the trade this estimate is for; must be one of the job's divisions
  tier: Tier;
  title: string;
  targetMarginBps: number;
  items: ScopeItemInput[];
};
export type ScopeItemInput = {
  kind: LineKind;
  productId?: string;          // a material line has a product OR a family (one color picked after signing)
  familyId?: string;
  description?: string;        // required for labor / misc lines
  quantity: number;
  unitCostCents?: number;      // labor / misc only; materials price from the catalog
  color?: string;
  unit?: string;               // labor / misc lines: what the quantity is measured in (sq, lf, ea)
  /** Filled from a template: how the quantity is worked out from the measurements (the server works it out again). */
  auto?: AutoSpec | null;
  /** The estimator typed over the worked-out quantity; kept as typed, also when the measurements change. */
  manual?: boolean;
};

export type ComputedItem = {
  /** Present on lines read back from the database; computed (unsaved) lines have none. */
  id?: string;
  kind: LineKind;
  sortOrder: number;
  productId: string | null;
  /** A product family (one product in several colors): the exact color SKU is picked after signing. */
  familyId?: string | null;
  /** After signing: the color SKU picked for a family line (never changes the price). */
  pickedProductId?: string | null;
  description: string;
  quantity: number;
  unitCostCents: number;
  unitPriceCents: number;
  color: string | null;
  /** Labor and other lines only: sq, lf, ea... Material lines use the catalog product's unit. */
  unit?: string | null;
  /** Lines filled from a template: the formula. Absent/null for lines typed by hand. */
  auto?: AutoSpec | null;
  /** True when the estimator typed over the worked-out quantity. */
  manual?: boolean;
};

export type ComputedScope = {
  division: Division;
  tier: Tier;
  title: string;
  targetMarginBps: number;
  /** "carrier" = an imported Xactimate estimate: never re-priced by margin, changed only by importing. Absent = "margin". */
  pricing?: "margin" | "carrier";
  items: ComputedItem[];
  costCents: number;
  saleCents: number;
  marginBps: number;
};

export type JobAccess = {
  id: string;
  stage: Stage;
  divisions: Division[];
  estimatorId: string | null;
  productionManagerId: string | null;
};

export type StoredScope = ComputedScope & { id: string; selected: boolean };

export type JobSummary = JobAccess & { jobNumber: number; jobType: "retail" | "insurance" | "condition_report" };

export interface ScopeStore {
  getJob(jobId: string): Promise<JobAccess | null>;
  /** All jobs, newest first. Callers filter with canReadScopes. */
  listJobs(): Promise<JobSummary[]>;
  /** User ids of Production Managers who manage any of these divisions. */
  divisionManagerIds(divisions: Division[]): Promise<string[]>;
  /** Divisions a Production Manager manages (any market). */
  divisionsManagedBy(userId: string): Promise<Division[]>;
  getEstimatorOwnTruck(userId: string): Promise<boolean>;
  listProducts(): Promise<Product[]>;
  /** Product families with their price (see familyEntries in catalog/families.ts). */
  listFamilies(): Promise<FamilyEntry[]>;
  listScopes(jobId: string): Promise<StoredScope[]>;
  /** Replace the scope for (jobId, division, tier), creating it if needed. */
  saveScope(jobId: string, scope: ComputedScope): Promise<StoredScope>;
}
