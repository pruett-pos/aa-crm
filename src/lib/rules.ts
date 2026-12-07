// A&A business rules. All money in integer cents, all rates in basis points
// (1% = 100 bps). Every function here is covered by tests/rules.test.ts.

export type Division =
  | "roofing" | "siding" | "gutters" | "windows_doors"
  | "insulation" | "spray_foam" | "commercial";

// ---------- Commission ----------
export const COMMISSION_BASE_BPS = 800;          // 8%
export const COMMISSION_OWN_TRUCK_BPS = 1000;    // 10% with own truck + fuel
export const COMMISSION_MARGIN_TARGET_BPS = 4000; // 40% gross margin
export const COMMISSION_STEP_MARGIN_BPS = 200;   // every 2 points below target...
export const COMMISSION_STEP_PENALTY_BPS = 100;  // ...costs 1 point of commission

/** Gross margin in bps: (sale - cost) / sale. */
export function grossMarginBps(saleCents: number, costCents: number): number {
  if (saleCents <= 0) return 0;
  return Math.round(((saleCents - costCents) * 10000) / saleCents);
}

/**
 * Commission rate for a job. Uses full 2-point steps below 40% GM
 * (SPEC open question #1). Never below 0.
 */
export function commissionRateBps(marginBps: number, ownTruck: boolean): number {
  const base = ownTruck ? COMMISSION_OWN_TRUCK_BPS : COMMISSION_BASE_BPS;
  if (marginBps >= COMMISSION_MARGIN_TARGET_BPS) return base;
  const shortfall = COMMISSION_MARGIN_TARGET_BPS - marginBps;
  const steps = Math.floor(shortfall / COMMISSION_STEP_MARGIN_BPS);
  return Math.max(0, base - steps * COMMISSION_STEP_PENALTY_BPS);
}

/** Commission earned so far — paid on amount collected, not amount sold. */
export function commissionEarnedCents(
  collectedCents: number, marginBps: number, ownTruck: boolean,
): number {
  return Math.round((collectedCents * commissionRateBps(marginBps, ownTruck)) / 10000);
}

// ---------- Scope of work pricing ----------
export const SCOPE_DEFAULT_TARGET_MARGIN_BPS = 4000; // 40%
export const DEFAULT_WASTE_PCT = 10;                 // roofing waste allowance pre-filled on new material lines
export const SCOPE_MAX_TARGET_MARGIN_BPS = 9500;     // 95%: keeps price finite and sane

/** Customer price for a cost at a target gross margin: cost / (1 - target). */
export function priceForTargetMarginCents(costCents: number, targetBps: number): number {
  if (!Number.isInteger(targetBps) || targetBps < 0 || targetBps > SCOPE_MAX_TARGET_MARGIN_BPS) {
    throw new RangeError(`Target margin must be 0 to ${SCOPE_MAX_TARGET_MARGIN_BPS} bps`);
  }
  return Math.round((costCents * 10000) / (10000 - targetBps));
}

export type ScopeLine = { quantity: number; unitCostCents: number; unitPriceCents: number };
export type ScopeTotals = { costCents: number; saleCents: number; marginBps: number };

/** Totals for a scope. Each line rounds to whole cents before summing. */
export function scopeTotals(lines: ScopeLine[]): ScopeTotals {
  let costCents = 0;
  let saleCents = 0;
  for (const l of lines) {
    costCents += Math.round(l.quantity * l.unitCostCents);
    saleCents += Math.round(l.quantity * l.unitPriceCents);
  }
  return { costCents, saleCents, marginBps: grossMarginBps(saleCents, costCents) };
}

/** Commission rate the estimator would earn if this scope sells as priced. */
export function scopeCommissionRateBps(totals: ScopeTotals, ownTruck: boolean): number {
  return commissionRateBps(totals.marginBps, ownTruck);
}

// ---------- Reporting ----------
/** A rate in basis points (e.g. close rate): part / whole, rounded. Zero when there is nothing to divide by. */
export function rateBps(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.round((part * 10000) / whole);
}

/** Spend divided by a count (cost per lead, cost per won job), in whole cents. Null when the count is zero. */
export function costPerCents(spendCents: number, count: number): number | null {
  if (count <= 0) return null;
  return Math.round(spendCents / count);
}

// ---------- Commission payouts and draws ----------
/**
 * What to pay for a period: everything unpaid and earned, minus draws already advanced.
 * Draws are absorbed up to the earned amount; any draw left over stays outstanding for next time.
 * Nothing is paid (and nothing is absorbed) if the unpaid total is zero or negative.
 */
export function netPayout(unpaidCents: number, drawsOutstandingCents: number): { payCents: number; drawsAppliedCents: number } {
  if (unpaidCents <= 0) return { payCents: 0, drawsAppliedCents: 0 };
  const drawsAppliedCents = Math.min(Math.max(0, drawsOutstandingCents), unpaidCents);
  return { payCents: unpaidCents - drawsAppliedCents, drawsAppliedCents };
}

/** Spread an applied amount across draws oldest first; a partly used draw keeps its remainder. */
export function allocateDraws(
  draws: { id: string; outstandingCents: number }[], appliedCents: number,
): { id: string; amountCents: number }[] {
  const total = draws.reduce((s, d) => s + d.outstandingCents, 0);
  if (appliedCents < 0 || appliedCents > total) throw new RangeError("Applied amount exceeds outstanding draws");
  const out: { id: string; amountCents: number }[] = [];
  let left = appliedCents;
  for (const d of draws) {
    if (left === 0) break;
    const take = Math.min(left, d.outstandingCents);
    if (take > 0) out.push({ id: d.id, amountCents: take });
    left -= take;
  }
  return out;
}

// ---------- Insurance contingency ----------
export const CONTINGENCY_FEE_BPS = 1000;   // 10% of insurance paid so far
export const CANCELLATION_FEE_BPS = 500;   // 5% of payout if homeowner walks after approval

/**
 * Contingency fee is 10% of what insurance has actually paid (ACV check, then
 * released depreciation) — not of approved RCV. Pass the running total of
 * carrier payments; the fee grows as payments arrive. Upgrade work is a
 * separate retail scope and is never included here.
 */
export function contingencyFeeCents(insurancePaidCents: number): number {
  return Math.round((insurancePaidCents * CONTINGENCY_FEE_BPS) / 10000);
}
export function cancellationFeeCents(payoutCents: number): number {
  return Math.round((payoutCents * CANCELLATION_FEE_BPS) / 10000);
}

// ---------- Deposits ----------
export const DEPOSIT_THRESHOLD_CENTS = 500_000; // $5,000
export const DEPOSIT_BPS = 5000;                // 50%

export function depositRequiredCents(contractCents: number, hasSpecialOrder: boolean): number {
  if (contractCents > DEPOSIT_THRESHOLD_CENTS || hasSpecialOrder) {
    return Math.round((contractCents * DEPOSIT_BPS) / 10000);
  }
  return 0;
}

// ---------- Payments ----------
export const PAYMENT_MAX_CENTS = 100_000_000; // $1,000,000 in one payment is surely a typo

/** Deposit still owed after what has been paid toward it. Never negative. */
export function depositDueCents(requiredCents: number, depositPaidCents: number): number {
  return Math.max(0, requiredCents - depositPaidCents);
}

/** Contract total minus everything collected so far. Never negative. */
export function balanceDueCents(contractCents: number, collectedCents: number): number {
  return Math.max(0, contractCents - collectedCents);
}

/** True if recording this payment would take total collected above the contract total. */
export function wouldOverpay(contractCents: number, collectedCents: number, amountCents: number): boolean {
  return collectedCents + amountCents > contractCents;
}

/**
 * Parse money typed by a person into whole cents, or null if it isn't a clean amount.
 * Accepts "1234", "1,234.50", "$99.9". Never uses floating point.
 */
export function parseDollarsToCents(input: string): number | null {
  const s = input.trim().replace(/^\$/, "");
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.replace(/,/g, "").split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

// ---------- Pruett pricing ----------
export const PRUETT_PLANS_BPS = {
  contractor: 700, contractor2: 300, builder: 1200, wholesale: 1800,
} as const;
export type PruettPlan = keyof typeof PRUETT_PLANS_BPS;

/** A&A buys at Builder (retail − 12%). */
export function pruettPriceCents(retailCents: number, plan: PruettPlan = "builder"): number {
  return Math.round((retailCents * (10000 - PRUETT_PLANS_BPS[plan])) / 10000);
}

/**
 * What A&A pays for one unit of a catalog material. A product synced from Pruett carries Pruett's own price at our level
 * (`price_cents`), which wins. A hand-entered product has none, so it is the retail price less the Builder discount.
 */
export function materialUnitCostCents(p: { retailCents: number; costCents?: number | null }): number {
  return p.costCents !== null && p.costCents !== undefined ? p.costCents : pruettPriceCents(p.retailCents);
}

/**
 * What one unit of a product family ("one product in several colors") costs A&A when the scope is priced: the HIGHEST
 * current cost among its active members, so the scope is never under-priced whichever color is picked after signing.
 * Inactive members are ignored. Null when no member is active: the family can't be priced (or sold) any more.
 */
export function familyUnitCostCents(
  members: readonly { retailCents: number; costCents?: number | null; active?: boolean }[],
): number | null {
  let max: number | null = null;
  for (const m of members) {
    if (m.active === false) continue;
    const c = materialUnitCostCents(m);
    if (max === null || c > max) max = c;
  }
  return max;
}

// ---------- Inspections ----------
export const CONDITION_REPORT_PRICE_CENTS = 24_900; // $249

// ---------- Call routing ----------
export type RouteTarget =
  | { kind: "estimator"; userId: string }
  | { kind: "production_manager"; userId: string };

/** Existing customer → their last estimator; otherwise → the division's PM. */
export function routeCall(
  lastEstimatorId: string | null,
  division: Division,
  pmByDivision: Partial<Record<Division, string>>,
): RouteTarget {
  if (lastEstimatorId) return { kind: "estimator", userId: lastEstimatorId };
  const pm = pmByDivision[division];
  if (!pm) throw new Error(`No Production Manager assigned for ${division}`);
  return { kind: "production_manager", userId: pm };
}

// ---------- Pipeline ----------
export const STAGES = [
  "new_lead", "appointment_set", "inspected",
  "contingency_signed", "claim_approved",
  "scope_presented", "contract_signed", "deposit_collected",
  "materials_ordered", "scheduled", "in_production",
  "closeout_punchlist", "invoiced", "depreciation_pending", "paid_in_full",
] as const;
export type Stage = (typeof STAGES)[number];
const INSURANCE_ONLY: Stage[] = ["contingency_signed", "claim_approved", "depreciation_pending"];

export function stagesFor(jobType: "retail" | "insurance"): Stage[] {
  return jobType === "insurance" ? [...STAGES] : STAGES.filter((s) => !INSURANCE_ONLY.includes(s));
}

/** Next stage; deposit stage is skipped when no deposit is required. */
export function nextStage(
  current: Stage, jobType: "retail" | "insurance", depositCents: number,
): Stage | null {
  const list = stagesFor(jobType);
  let i = list.indexOf(current) + 1;
  if (list[i] === "deposit_collected" && depositCents === 0) i++;
  return list[i] ?? null;
}

// ---------- Closeout and invoicing ----------
/** Invoice terms: due on receipt, so the due date is the invoice date. */
export const INVOICE_TERMS_DAYS = 0;

/** A YYYY-MM-DD date plus whole days. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export type InvoiceGate =
  | { ok: true }
  | { ok: false; reason: "wrong_stage" | "no_contract" | "no_punchlist" | "punchlist_open" | "invoice_exists" };

/**
 * May this job be invoiced? It must be in closeout (or already invoiced with its invoice voided, to reissue), the
 * contract must be signed, and the punchlist must exist with every item done. One live invoice per job.
 */
export function invoiceGate(a: {
  stage: string; contractSigned: boolean; items: { done: boolean }[]; hasLiveInvoice: boolean;
}): InvoiceGate {
  if (a.stage !== "closeout_punchlist" && a.stage !== "invoiced") return { ok: false, reason: "wrong_stage" };
  if (!a.contractSigned) return { ok: false, reason: "no_contract" };
  if (a.hasLiveInvoice) return { ok: false, reason: "invoice_exists" };
  if (a.items.length === 0) return { ok: false, reason: "no_punchlist" };
  if (a.items.some((i) => !i.done)) return { ok: false, reason: "punchlist_open" };
  return { ok: true };
}

/** Once an invoiced job's balance reaches zero it is paid in full. Never moves a stage backward. */
export function stageAfterPayment(stage: string, balanceCents: number): Stage | null {
  return (stage === "invoiced" || stage === "depreciation_pending") && balanceCents <= 0 ? "paid_in_full" : null;
}

// ---------- Xactimate (insurance carrier estimates) ----------
// Decided by AL (2026-12): an insurance job's revenue is the carrier's RCV as priced in the imported estimate, and its
// cost is A&A's own mapped cost (Pruett Builder materials + sub labor rates). Commission and margin run on those two
// through the usual grossMarginBps / commission rules. Nothing here guesses: a number that does not add up is reported.

/**
 * A money amount as Xactimate prints it, in cents: "1,879.07", "0.00", "(313.18)" and "<313.18>" (depreciation is
 * printed in brackets; the amount is returned as a positive number). Null when it is not exactly a money amount.
 */
export function parseXactimateMoneyCents(token: string): number | null {
  let s = token.trim().replace(/^\$/, "");
  const bracketed = /^\((.*)\)$/.exec(s) ?? /^<(.*)>$/.exec(s);
  if (bracketed) s = bracketed[1].trim().replace(/^\$/, "");
  if (s.startsWith("-")) s = s.slice(1);
  if (!/^(\d{1,3}(,\d{3})+|\d+)\.\d{2}$/.test(s)) return null;
  const [whole, frac] = s.replace(/,/g, "").split(".");
  const cents = Number(whole) * 100 + Number(frac);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Quantity x unit price, rounded to the cent once per line (how Xactimate and scopeTotals both round). */
export function lineExtensionCents(quantity: number, unitPriceCents: number): number {
  return Math.round(quantity * unitPriceCents);
}

/** Allowed difference when checking a printed figure against the numbers it should add up from (rounding). */
export const XACTIMATE_TOLERANCE_CENTS = 1;

export type XactimateLineNumbers = {
  quantity: number | null; unitPriceCents: number | null; taxCents: number | null; opCents: number | null;
  rcvCents: number | null; depreciationCents: number | null; acvCents: number | null;
};
export type MoneyMismatch = { field: string; pdfCents: number; computedCents: number };

/** Does one line add up? RCV = quantity x unit price + tax + O&P, and ACV = RCV - depreciation. Unread numbers are skipped (reported elsewhere). */
export function xactimateLineMismatches(l: XactimateLineNumbers): MoneyMismatch[] {
  const out: MoneyMismatch[] = [];
  if (l.quantity !== null && l.unitPriceCents !== null && l.taxCents !== null && l.opCents !== null && l.rcvCents !== null) {
    const computed = lineExtensionCents(l.quantity, l.unitPriceCents) + l.taxCents + l.opCents;
    if (Math.abs(computed - l.rcvCents) > XACTIMATE_TOLERANCE_CENTS) out.push({ field: "rcv", pdfCents: l.rcvCents, computedCents: computed });
  }
  if (l.rcvCents !== null && l.depreciationCents !== null && l.acvCents !== null) {
    const computed = l.rcvCents - l.depreciationCents;
    if (Math.abs(computed - l.acvCents) > XACTIMATE_TOLERANCE_CENTS) out.push({ field: "acv", pdfCents: l.acvCents, computedCents: computed });
  }
  return out;
}

export type XactimateSummary = {
  lineItemTotalCents: number | null; materialTaxCents: number | null; overheadCents: number | null; profitCents: number | null;
  rcvCents: number | null; depreciationCents: number | null; acvCents: number | null; deductibleCents: number | null;
  netClaimCents: number | null;
};

/** The totals worked out from the lines (every line must be fully read for a total to exist). */
export function xactimateLineTotals(lines: XactimateLineNumbers[]): {
  lineItemTotalCents: number | null; taxCents: number | null; opCents: number | null;
  rcvCents: number | null; depreciationCents: number | null; acvCents: number | null;
} {
  const sum = (f: (l: XactimateLineNumbers) => number | null) =>
    lines.reduce<number | null>((s, l) => { const v = f(l); return s === null || v === null ? null : s + v; }, 0);
  return {
    lineItemTotalCents: sum((l) => (l.quantity === null || l.unitPriceCents === null ? null : lineExtensionCents(l.quantity, l.unitPriceCents))),
    taxCents: sum((l) => l.taxCents),
    opCents: sum((l) => l.opCents),
    rcvCents: sum((l) => l.rcvCents),
    depreciationCents: sum((l) => l.depreciationCents),
    acvCents: sum((l) => l.acvCents),
  };
}

/**
 * Check the PDF's summary against its own lines and against itself. Every figure that was read and does not match is
 * returned; nothing is corrected. RCV = line item total + tax + overhead + profit; ACV = RCV - depreciation;
 * net claim = ACV - deductible.
 */
export function xactimateSummaryMismatches(lines: XactimateLineNumbers[], s: XactimateSummary): MoneyMismatch[] {
  const t = xactimateLineTotals(lines);
  const out: MoneyMismatch[] = [];
  const check = (field: string, pdf: number | null, computed: number | null) => {
    if (pdf !== null && computed !== null && Math.abs(pdf - computed) > XACTIMATE_TOLERANCE_CENTS) out.push({ field, pdfCents: pdf, computedCents: computed });
  };
  check("lineItemTotal", s.lineItemTotalCents, t.lineItemTotalCents);
  check("materialTax", s.materialTaxCents, t.taxCents);
  check("overheadAndProfit", s.overheadCents !== null && s.profitCents !== null ? s.overheadCents + s.profitCents : null, t.opCents);
  check("rcv", s.rcvCents, t.rcvCents);
  check("depreciation", s.depreciationCents, t.depreciationCents);
  check("acv", s.acvCents, t.acvCents);
  if (s.lineItemTotalCents !== null && s.materialTaxCents !== null && s.overheadCents !== null && s.profitCents !== null) {
    check("rcvFromSummary", s.rcvCents, s.lineItemTotalCents + s.materialTaxCents + s.overheadCents + s.profitCents);
  }
  if (s.rcvCents !== null && s.depreciationCents !== null) check("acvFromSummary", s.acvCents, s.rcvCents - s.depreciationCents);
  if (s.acvCents !== null && s.deductibleCents !== null) check("netClaim", s.netClaimCents, s.acvCents - s.deductibleCents);
  return out;
}
