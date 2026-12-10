import type { Division, MoneyMismatch, XactimateSummary } from "../rules.ts";

/** One row of text on a PDF page, left to right. */
/** One printed row. x and font are those of its first piece of text, when the PDF reader gives them. */
export type TextRow = { page: number; y: number; text: string; x?: number; font?: string };

/** Something the parser could not read. It is shown on the review screen and is never guessed. */
export type ParseProblem = { field: string; message: string; raw?: string };

export type ParsedLine = {
  /** The number Xactimate printed before the description ("1."). */
  lineNo: number | null;
  section: string;
  description: string;
  quantity: number | null;
  unit: string | null;
  unitPriceCents: number | null;
  taxCents: number | null;
  opCents: number | null;
  rcvCents: number | null;
  depreciationCents: number | null;
  acvCents: number | null;
  /** Text printed under the line, e.g. "Incl. 10% waste". */
  note: string | null;
  problems: ParseProblem[];
  /** The row as read, for the review screen. */
  raw: string;
};

export type ParsedEstimate = {
  estimateName: string | null;
  priceList: string | null;
  claimNumber: string | null;
  sections: string[];
  lines: ParsedLine[];
  summary: XactimateSummary;
  /** Estimate-level problems: missing header fields, rows that were not understood. */
  problems: ParseProblem[];
};

/** A line item the person checked (and fixed) on the review screen; every number is present. */
export type ReviewedLine = {
  lineNo: number | null; section: string; description: string; quantity: number; unit: string;
  unitPriceCents: number; taxCents: number; opCents: number; rcvCents: number; depreciationCents: number; acvCents: number;
  note: string | null;
};

export type CheckResult = {
  /** Per line (by index): numbers that do not add up. */
  lineMismatches: { index: number; mismatches: MoneyMismatch[] }[];
  /** PDF summary vs the lines. */
  summaryMismatches: MoneyMismatch[];
  /** Lines with a number missing (must be typed in before applying). */
  unreadableLines: number[];
  /** Summary figures that could not be read. */
  missingSummary: (keyof XactimateSummary)[];
};

// ---------- Mapping to A&A's cost ----------
export type MappingItem =
  | { kind: "material"; productId: string; factor: number }
  | { kind: "labor"; description: string; unit: string; unitCostCents: number; factor: number };

export type Mapping = {
  matchKey: string;
  description: string;
  unit: string | null;
  items: MappingItem[];
  /** A&A has no cost of its own for this line. */
  noCost: boolean;
};

export type SectionTrade = { matchKey: string; division: Division };

// ---------- Supplements ----------
export type LineChange = {
  key: string; section: string; description: string;
  before: { quantity: number; unitPriceCents: number; rcvCents: number };
  after: { quantity: number; unitPriceCents: number; rcvCents: number };
};
export type EstimateDiff = {
  added: { section: string; description: string; quantity: number; unit: string; rcvCents: number }[];
  removed: { section: string; description: string; quantity: number; unit: string; rcvCents: number }[];
  changed: LineChange[];
  rcvBeforeCents: number;
  rcvAfterCents: number;
  rcvDiffCents: number;
};
