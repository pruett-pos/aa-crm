import type { Division } from "../rules.ts";
import type { JobStageOrClosed, TradeStatus } from "../production/types.ts";

export type WorkOrderStatus = "draft" | "issued";

/** One task on a work order. There is deliberately no price, cost or rate here. */
export type WorkOrderLine = {
  id: string;
  sortOrder: number;
  /** The scope line it came from; null when the estimator added it by hand. */
  sourceItemId: string | null;
  description: string;
  quantity: number;
  unit: string;
  note: string | null;
};

export type WorkOrder = {
  id: string;
  jobId: string;
  division: Division;
  status: WorkOrderStatus;
  notes: string | null;
  createdAt: Date;
  issuedAt: Date | null;
  lines: WorkOrderLine[];
};

export type WorkOrderJob = {
  id: string;
  jobNumber: number;
  stage: JobStageOrClosed;
  estimatorId: string | null;
  divisions: Division[];
  address: string;
  contractSigned: boolean;
};

export type WorkOrderTrade = {
  division: Division;
  status: TradeStatus;
  installDate: string | null;
  crewLeaderId: string | null;
  crewLeaderName: string | null;
};

/** A labor or other line of the chosen package, as it will be copied onto the work order. */
export type SourceLine = { itemId: string; description: string; quantity: number; unit: string };
/**
 * A material of the chosen package, for the crew's copy (no price). For an "any color" (family) line it is the color SKU
 * picked after signing (name and number); until then the family name, with `needsPick`.
 */
export type MaterialLine = { description: string; sku?: string | null; unit: string; quantity: number; color: string | null; needsPick?: boolean };

/** A signed job whose material list still has "any color" lines without a color SKU. */
export type OpenMaterialList = {
  jobId: string; jobNumber: number; customerName: string; address: string; estimatorId: string | null;
  /** When the contract was signed: the reminders count days open from here. */
  signedAt: Date;
  /** Trades with lines left to pick, and how many. */
  trades: { division: Division; missing: number }[];
};

export type NewLine = { sourceItemId: string | null; description: string; quantity: number; unit: string; note: string | null };

/** Everything done to one job's work orders runs inside this, with the job locked. */
export interface WorkOrderTx {
  getJob(): Promise<WorkOrderJob | null>;
  listOrders(): Promise<WorkOrder[]>;
  /** Labor and other lines of the chosen package for a trade. Empty when no package is chosen. */
  sourceLines(division: Division): Promise<SourceLine[]>;
  /** How many "any color" lines of the chosen package still have no color SKU picked (0 when an admin overrode the trade). */
  picksMissing(division: Division): Promise<number>;
  insertOrder(division: Division, lines: NewLine[], actorId: string | null): Promise<void>;
  setNotes(orderId: string, notes: string | null): Promise<void>;
  addLine(orderId: string, line: NewLine): Promise<void>;
  setLineNote(orderId: string, lineId: string, note: string | null): Promise<boolean>;
  /** Only a hand-added line (no source) can be removed. */
  removeHandLine(orderId: string, lineId: string): Promise<boolean>;
  setStatus(orderId: string, status: WorkOrderStatus, actorId: string | null, at: Date): Promise<void>;
}

export interface WorkOrderStore {
  getJob(jobId: string): Promise<WorkOrderJob | null>;
  listTrades(jobId: string): Promise<WorkOrderTrade[]>;
  pmDivisions(userId: string): Promise<Division[]>;
  listOrders(jobId: string): Promise<WorkOrder[]>;
  materials(jobId: string, division: Division): Promise<MaterialLine[]>;
  /** How many "any color" lines of this trade's chosen package still have no color SKU picked (0 when overridden). */
  picksMissing(jobId: string, division: Division): Promise<number>;
  /**
   * Signed jobs whose material list is still open: "any color" lines with no color SKU picked, per trade (trades an admin
   * overrode left out), not yet ordered, not closed. The one source for the in-CRM reminders.
   */
  openMaterialLists(): Promise<OpenMaterialList[]>;
  transaction<T>(jobId: string, fn: (tx: WorkOrderTx) => Promise<T>): Promise<T>;
}
