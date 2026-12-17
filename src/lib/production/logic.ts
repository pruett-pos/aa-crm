import { localDate } from "../commission/periods.ts";
import type { Division } from "../rules.ts";
import { DIVISIONS } from "../leads/types.ts";
import { checkInstallDate } from "./dates.ts";
import type { AuditEntry } from "../audit/index.ts";
import { missingPicks } from "./material-gate.ts";
import { buildMaterialList, type MaterialList } from "./materials.ts";
import { depositGateMet, isOpen, jobRights, tradeRights } from "./rights.ts";
import { jobStageFromProduction } from "./stages.ts";
import type { Actor, MaterialListOverride, ProductionJob, ProductionStore, ProductionTx, ScheduleItem, TradeRow } from "./types.ts";

export type ProductionErrorCode =
  | "not_found" | "forbidden" | "closed" | "no_signed_contract" | "deposit_not_covered" | "materials_not_ordered"
  | "bad_status" | "date_required" | "date_invalid" | "date_in_past" | "date_too_far" | "crew_invalid" | "crew_required"
  | "already_ordered" | "po_required" | "selections_locked" | "selection_invalid" | "division_not_on_job" | "invalid_range"
  | "pick_invalid" | "material_list_incomplete" | "reason_required" | "nothing_to_override";

export class ProductionError extends Error {
  code: ProductionErrorCode;
  /** For material_list_incomplete: how many lines still need a color SKU. */
  count: number | null;
  constructor(code: ProductionErrorCode, message?: string, count: number | null = null) {
    super(message ?? code);
    this.code = code;
    this.count = count;
  }
}

/** The material-list gate: refuse while family lines (of one trade, or the whole job) still have no color SKU picked. */
async function requirePicks(tx: ProductionTx, division?: Division) {
  const missing = missingPicks(await tx.chosenMaterialLines(), { division, overridden: await tx.overriddenDivisions() });
  if (missing > 0) {
    throw new ProductionError("material_list_incomplete", `${missing} material ${missing === 1 ? "line still needs" : "lines still need"} a color SKU picked`, missing);
  }
}

const EMPTY_TRADE = (division: Division): TradeRow => ({
  division, status: "not_scheduled", installDate: null, crewLeaderId: null, crewLeaderName: null,
  proposedBy: null, confirmedBy: null, startedAt: null, completedAt: null, notes: null,
});

/** One row per trade on the job; a trade with no row yet is "not scheduled". */
export function mergeTrades(divisions: readonly Division[], rows: TradeRow[]): TradeRow[] {
  return divisions.map((d) => rows.find((r) => r.division === d) ?? EMPTY_TRADE(d));
}

async function pmDivisionsFor(store: ProductionStore, actor: Actor): Promise<Division[]> {
  return actor.role === "production_manager" ? store.pmDivisions(actor.id) : [];
}

function requireOpenGated(job: ProductionJob) {
  if (!isOpen(job)) throw new ProductionError("closed", "This job is closed");
  if (!job.contractSigned) throw new ProductionError("no_signed_contract", "The contract isn't signed yet");
  if (!depositGateMet(job)) throw new ProductionError("deposit_not_covered", "The deposit isn't covered yet");
}

/** Colors can be entered once the contract is signed; the deposit only gates ordering and scheduling. */
function requireOpenSigned(job: ProductionJob) {
  if (!isOpen(job)) throw new ProductionError("closed", "This job is closed");
  if (!job.contractSigned) throw new ProductionError("no_signed_contract", "The contract isn't signed yet");
}

function dateProblem(date: string, today: string): never | void {
  const p = checkInstallDate(date, today);
  if (p === "invalid") throw new ProductionError("date_invalid", "Enter a real date");
  if (p === "in_the_past") throw new ProductionError("date_in_past", "The install date can't be in the past");
  if (p === "too_far_ahead") throw new ProductionError("date_too_far", "The install date is more than a year away");
}

/** After any change: keep the job's install date at its earliest trade date and move its stage forward if the trades call for it. */
async function syncJob(tx: ProductionTx, job: ProductionJob, actorId: string): Promise<void> {
  const trades = mergeTrades(job.divisions, await tx.listTrades());
  const dates = trades.map((t) => t.installDate).filter((d): d is string => d !== null).sort();
  await tx.setJobInstallDate(dates[0] ?? null);
  const fresh = (await tx.getJob()) ?? job;
  const next = jobStageFromProduction(fresh.stage, { materialsOrdered: fresh.materialsOrderedAt !== null, trades: trades.map((t) => t.status) });
  if (next) await tx.setStage(fresh.stage, next, actorId);
}

function tradeOrThrow(job: ProductionJob, division: string): Division {
  if (!(DIVISIONS as readonly string[]).includes(division) || !job.divisions.includes(division as Division)) {
    throw new ProductionError("division_not_on_job", "That trade isn't on this job");
  }
  return division as Division;
}

// ---------- Propose a date (estimator or admin) ----------
export async function proposeInstall(
  store: ProductionStore, a: { actor: Actor; jobId: string; division: string; installDate: string }, now: () => Date = () => new Date(),
): Promise<TradeRow> {
  const pm = await pmDivisionsFor(store, a.actor);
  return store.transaction(a.jobId, async (tx) => {
    const job = await tx.getJob();
    if (!job) throw new ProductionError("not_found");
    const division = tradeOrThrow(job, a.division);
    const trade = mergeTrades(job.divisions, await tx.listTrades()).find((t) => t.division === division)!;
    const r = tradeRights(a.actor, job, trade, pm);
    if (!jobRights(a.actor, job, pm).canViewAll) throw new ProductionError("forbidden");
    requireOpenGated(job);
    dateProblem(a.installDate, localDate(now()));
    if (!r.canPropose) throw new ProductionError("bad_status", "The date can't be proposed in this state");
    // A date change on an already confirmed trade (admin) keeps it confirmed with its crew.
    await tx.upsertTrade(division, { status: trade.status === "scheduled" ? "scheduled" : "proposed", installDate: a.installDate, proposedBy: a.actor.id });
    await tx.logEvent({ division, actorId: a.actor.id, action: "propose", detail: a.installDate });
    await syncJob(tx, job, a.actor.id);
    return mergeTrades(job.divisions, await tx.listTrades()).find((t) => t.division === division)!;
  });
}

// ---------- Confirm: assign the crew leader (the trade's PM or admin) ----------
export async function confirmInstall(
  store: ProductionStore, a: { actor: Actor; jobId: string; division: string; installDate?: string | null; crewLeaderId: string | null },
  now: () => Date = () => new Date(),
): Promise<{ trade: TradeRow; conflicts: { jobNumber: number; division: Division }[] }> {
  const pm = await pmDivisionsFor(store, a.actor);
  const crewOk = a.crewLeaderId ? await store.isActiveCrewLeader(a.crewLeaderId) : false;
  return store.transaction(a.jobId, async (tx) => {
    const job = await tx.getJob();
    if (!job) throw new ProductionError("not_found");
    const division = tradeOrThrow(job, a.division);
    const trade = mergeTrades(job.divisions, await tx.listTrades()).find((t) => t.division === division)!;
    const isConfirmer = a.actor.role === "admin" || (a.actor.role === "production_manager" && pm.includes(division));
    if (!isConfirmer) throw new ProductionError("forbidden");
    requireOpenGated(job);
    if (!job.materialsOrderedAt) throw new ProductionError("materials_not_ordered", "Record the materials order first");
    await requirePicks(tx, division);
    if (!tradeRights(a.actor, job, trade, pm).canConfirm) throw new ProductionError("bad_status", "This trade has already started");
    const date = a.installDate ?? trade.installDate;
    if (!date) throw new ProductionError("date_required", "Choose an install date");
    dateProblem(date, localDate(now()));
    if (!a.crewLeaderId) throw new ProductionError("crew_required", "Choose a crew leader");
    if (!crewOk) throw new ProductionError("crew_invalid", "That person isn't an active crew leader");

    const conflicts = await tx.crewConflicts(a.crewLeaderId, date, { jobId: job.id, division });
    await tx.upsertTrade(division, { status: "scheduled", installDate: date, crewLeaderId: a.crewLeaderId, confirmedBy: a.actor.id });
    await tx.logEvent({ division, actorId: a.actor.id, action: "confirm", detail: `${date} crew ${a.crewLeaderId}` });
    await syncJob(tx, job, a.actor.id);
    return { trade: mergeTrades(job.divisions, await tx.listTrades()).find((t) => t.division === division)!, conflicts };
  });
}

// ---------- Start and complete (assigned crew leader, the trade's PM, or admin) ----------
async function moveTrade(
  store: ProductionStore, a: { actor: Actor; jobId: string; division: string }, kind: "start" | "complete", now: () => Date,
): Promise<TradeRow> {
  const pm = await pmDivisionsFor(store, a.actor);
  return store.transaction(a.jobId, async (tx) => {
    const job = await tx.getJob();
    if (!job) throw new ProductionError("not_found");
    const division = tradeOrThrow(job, a.division);
    const trade = mergeTrades(job.divisions, await tx.listTrades()).find((t) => t.division === division)!;
    const r = tradeRights(a.actor, job, trade, pm);
    const involved = a.actor.role === "admin" || (a.actor.role === "production_manager" && pm.includes(division)) || trade.crewLeaderId === a.actor.id;
    if (!involved) throw new ProductionError("forbidden");
    if (!isOpen(job)) throw new ProductionError("closed");
    if (!(kind === "start" ? r.canStart : r.canComplete)) throw new ProductionError("bad_status", kind === "start" ? "Only a scheduled trade can be started" : "Only a trade in production can be completed");
    const at = now();
    await tx.upsertTrade(division, kind === "start" ? { status: "in_production", startedAt: at } : { status: "complete", completedAt: at });
    await tx.logEvent({ division, actorId: a.actor.id, action: kind });
    await syncJob(tx, job, a.actor.id);
    return mergeTrades(job.divisions, await tx.listTrades()).find((t) => t.division === division)!;
  });
}
export const startTrade = (store: ProductionStore, a: { actor: Actor; jobId: string; division: string }, now: () => Date = () => new Date()) => moveTrade(store, a, "start", now);
export const completeTrade = (store: ProductionStore, a: { actor: Actor; jobId: string; division: string }, now: () => Date = () => new Date()) => moveTrade(store, a, "complete", now);

// ---------- Materials order and colors (estimator or admin) ----------
export async function recordMaterialsOrder(
  store: ProductionStore, a: { actor: Actor; jobId: string; poReference: string; notes?: string | null }, now: () => Date = () => new Date(),
): Promise<void> {
  const pm = await pmDivisionsFor(store, a.actor);
  const po = a.poReference.trim();
  await store.transaction(a.jobId, async (tx) => {
    const job = await tx.getJob();
    if (!job) throw new ProductionError("not_found");
    if (!jobRights(a.actor, job, pm).canViewAll) throw new ProductionError("forbidden");
    requireOpenGated(job);
    if (job.materialsOrderedAt) throw new ProductionError("already_ordered", "Materials were already ordered for this job");
    if (po.length < 1 || po.length > 60) throw new ProductionError("po_required", "Enter the purchase order number");
    await requirePicks(tx);
    await tx.setMaterialsOrder(now(), a.actor.id, po, a.notes?.trim().slice(0, 300) || null);
    await tx.logEvent({ division: null, actorId: a.actor.id, action: "materials_ordered", detail: po });
    await syncJob(tx, job, a.actor.id);
  });
}

export type SelectionInput = { itemId: string; color?: string | null; productId?: string | null };

/**
 * Save the material list: the exact color SKU for each family line and an optional free-text color for other lines.
 * A pick must be an active member of that line's family. Nothing here touches a price: the signed price stays.
 * Locked once the materials order is recorded.
 */
export async function saveSelections(store: ProductionStore, a: { actor: Actor; jobId: string; items: SelectionInput[] }, now: () => Date = () => new Date()): Promise<void> {
  const pm = await pmDivisionsFor(store, a.actor);
  const products = new Map((await store.listProducts()).map((p) => [p.id, p]));
  await store.transaction(a.jobId, async (tx) => {
    const job = await tx.getJob();
    if (!job) throw new ProductionError("not_found");
    if (!jobRights(a.actor, job, pm).canViewAll) throw new ProductionError("forbidden");
    requireOpenSigned(job);
    if (job.materialsOrderedAt) throw new ProductionError("selections_locked", "Materials are already ordered, so the material list is locked");
    const lines = new Map((await tx.chosenMaterialLines()).map((l) => [l.id, l]));
    const colors: { itemId: string; color: string | null }[] = [];
    const picks: { itemId: string; productId: string | null }[] = [];
    for (const i of a.items) {
      const line = lines.get(i.itemId);
      if (!line) throw new ProductionError("selection_invalid", "That line isn't part of a chosen package");
      if (line.familyId) {
        if (i.productId === undefined) continue;
        if (i.productId !== null) {
          const p = products.get(i.productId);
          if (!p || p.familyId !== line.familyId || p.active === false) throw new ProductionError("pick_invalid", "That SKU isn't an active color of this line's product");
        }
        if (i.productId !== line.pickedProductId) picks.push({ itemId: i.itemId, productId: i.productId });
      } else {
        if (i.productId) throw new ProductionError("pick_invalid", "Only an \"any color\" line takes a color SKU");
        if (i.color === undefined) continue;
        const color = i.color?.trim() || null;
        if (color && color.length > 60) throw new ProductionError("selection_invalid", "A color name is too long");
        colors.push({ itemId: i.itemId, color });
      }
    }
    if (colors.length) await tx.setColors(colors);
    if (picks.length) await tx.setPicks(picks, a.actor.id, now());
    await tx.logEvent({ division: null, actorId: a.actor.id, action: "selections", detail: `${colors.length} colors, ${picks.length} SKUs picked` });
  });
}

/**
 * Admin only: let one trade go ahead (materials order, work order, crew confirmation) while some of its family lines
 * still have no color SKU. The reason is required; the caller records it in the audit log too.
 */
export async function overrideMaterialList(
  store: ProductionStore, a: { actor: Actor; jobId: string; division: string; reason: string },
  audit: (entry: AuditEntry) => Promise<void> = async () => {},
): Promise<{ division: Division; missing: number }> {
  if (a.actor.role !== "admin") throw new ProductionError("forbidden");
  const reason = a.reason.replace(/\s+/g, " ").trim();
  if (reason.length < 5 || reason.length > 500) throw new ProductionError("reason_required", "Give a reason of 5 to 500 characters");
  const r = await store.transaction(a.jobId, async (tx) => {
    const job = await tx.getJob();
    if (!job) throw new ProductionError("not_found");
    const division = tradeOrThrow(job, a.division);
    requireOpenSigned(job);
    if (job.materialsOrderedAt) throw new ProductionError("selections_locked", "Materials are already ordered, so the material list is locked");
    const missing = missingPicks(await tx.chosenMaterialLines(), { division });
    if (missing === 0) throw new ProductionError("nothing_to_override", "Every line on this trade already has its color SKU");
    await tx.addOverride(division, reason, a.actor.id);
    await tx.logEvent({ division, actorId: a.actor.id, action: "material_list_override", detail: `${missing} lines: ${reason}`.slice(0, 500) });
    return { division, missing, jobNumber: job.jobNumber };
  });
  await audit({
    action: "production.material_list_override", entityType: "job", entityId: a.jobId,
    summary: `Job ${r.jobNumber}: ${r.division} allowed to go ahead with ${r.missing} color SKU(s) not picked`,
    details: { division: r.division, missing: r.missing, reason },
  });
  return { division: r.division, missing: r.missing };
}

// ---------- What each person sees ----------
export type TradeView = {
  division: Division; status: TradeRow["status"]; installDate: string | null; crewLeaderName: string | null; crewLeaderId: string | null;
  rights: ReturnType<typeof tradeRights>;
};
export type ProductionView = {
  job: {
    id: string; jobNumber: number; stage: string; propertyAddress: string; customerName: string | null;
    materialsOrdered: { at: string; poReference: string | null } | null; depositGateMet: boolean; contractSigned: boolean;
  };
  rights: ReturnType<typeof jobRights>;
  trades: TradeView[];
  crewLeaders: { id: string; fullName: string }[];
  materials: MaterialList | null;
  /** The material lines of the chosen packages, for the post-signing material list (estimator and admin only). */
  selectionLines: SelectionLine[];
  /** Trades an admin let through without every color SKU picked. */
  overrides: { division: Division; reason: string; actorName: string | null; at: string }[];
  /** Family lines with no color SKU picked, per trade (overridden trades count 0). */
  missingPicks: Partial<Record<Division, number>>;
  canOverride: boolean;
};
export type SelectionLine = {
  itemId: string; division: Division; description: string; unit: string; quantity: number; color: string | null;
  /** Set on an "any color" line: the family it stands for, its active colors, and the SKU picked (if any). */
  familyId: string | null;
  options: { id: string; name: string; sku: string | null }[];
  pickedProductId: string | null;
};

function selectionLinesFor(chosen: Awaited<ReturnType<ProductionStore["getChosenScopes"]>>, products: Awaited<ReturnType<ProductionStore["listProducts"]>>): SelectionLine[] {
  const byId = new Map(products.map((p) => [p.id, p]));
  const members = (familyId: string) => products.filter((p) => p.familyId === familyId && p.active !== false)
    .map((p) => ({ id: p.id, name: p.name, sku: p.sku ?? null })).sort((x, y) => x.name.localeCompare(y.name));
  return chosen.flatMap((s) => s.items.flatMap((i, idx): SelectionLine[] => {
    if (i.kind !== "material") return [];
    const familyId = i.familyId ?? null;
    return [{
      itemId: i.id ?? `${s.id}:${idx}`, division: s.division, description: i.description,
      unit: (i.productId && byId.get(i.productId)?.unit) || i.unit || "ea", quantity: i.quantity, color: familyId ? null : i.color,
      familyId, options: familyId ? members(familyId) : [], pickedProductId: familyId ? i.pickedProductId ?? null : null,
    }];
  }));
}

export async function productionView(store: ProductionStore, actor: Actor, jobId: string): Promise<ProductionView> {
  const job = await store.getJob(jobId);
  if (!job) throw new ProductionError("not_found");
  const pm = await pmDivisionsFor(store, actor);
  const trades = mergeTrades(job.divisions, await store.listTrades(jobId));
  const visible = trades.filter((t) => tradeRights(actor, job, t, pm).canView);
  if (visible.length === 0) throw new ProductionError("forbidden");
  const rights = jobRights(actor, job, pm);

  // Materials: everything for staff, only your own trades for a PM or crew leader. Never any prices.
  const chosen = await store.getChosenScopes(jobId);
  const products = await store.listProducts();
  const materials = job.contractSigned
    ? buildMaterialList(chosen, products, rights.canViewAll ? undefined : visible.map((t) => t.division))
    : null;
  const overrides: MaterialListOverride[] = job.contractSigned ? await store.listOverrides(jobId) : [];
  const gateLines = chosen.flatMap((s) => s.items.filter((i) => i.kind === "material").map((i) => ({ division: s.division, familyId: i.familyId, pickedProductId: i.pickedProductId })));
  const missingByTrade = Object.fromEntries(visible.map((t) => [t.division, missingPicks(gateLines, { division: t.division, overridden: overrides.map((o) => o.division) })]));
  const canConfirmAny = visible.some((t) => tradeRights(actor, job, t, pm).canConfirm);
  return {
    job: {
      id: job.id, jobNumber: job.jobNumber, stage: job.stage, propertyAddress: job.propertyAddress,
      customerName: job.customerName,       // crew leaders see the customer's name (decided 2026-12), never their phone or any price
      materialsOrdered: job.materialsOrderedAt ? { at: job.materialsOrderedAt.toISOString(), poReference: job.poReference } : null,
      depositGateMet: depositGateMet(job), contractSigned: job.contractSigned,
    },
    rights,
    trades: visible.map((t) => ({
      division: t.division, status: t.status, installDate: t.installDate, crewLeaderName: t.crewLeaderName, crewLeaderId: t.crewLeaderId,
      rights: tradeRights(actor, job, t, pm),
    })),
    selectionLines: rights.canViewAll && job.contractSigned ? selectionLinesFor(chosen, products) : [],
    overrides: overrides.filter((o) => visible.some((t) => t.division === o.division))
      .map((o) => ({ division: o.division, reason: o.reason, actorName: o.actorName, at: o.at.toISOString() })),
    missingPicks: job.contractSigned ? missingByTrade : {},
    canOverride: actor.role === "admin" && job.contractSigned && !job.materialsOrderedAt && isOpen(job),
    crewLeaders: canConfirmAny ? await store.listCrewLeaders() : [],
    materials,
  };
}

// ---------- The schedule board ----------
export type BoardFilters = { division?: string | null; crewLeaderId?: string | null };
export type BoardItem = Omit<ScheduleItem, "customerName" | "estimatorId"> & { customerName: string | null };
export type Board = { items: BoardItem[]; needsDate: BoardItem[]; needsCrew: BoardItem[] };

export async function scheduleBoard(
  store: ProductionStore, actor: Actor, range: { from: string; to: string }, filters: BoardFilters = {},
): Promise<Board> {
  if (!["admin", "estimator", "production_manager", "crew_leader"].includes(actor.role)) throw new ProductionError("forbidden");
  const pm = await pmDivisionsFor(store, actor);
  const mine = (i: ScheduleItem) =>
    actor.role === "admin" ? true
    : actor.role === "estimator" ? i.estimatorId === actor.id
    : actor.role === "production_manager" ? pm.includes(i.division)
    : i.crewLeaderId === actor.id && (i.status === "scheduled" || i.status === "in_production" || i.status === "complete");
  const passes = (i: ScheduleItem) =>
    mine(i) && (!filters.division || i.division === filters.division) && (!filters.crewLeaderId || i.crewLeaderId === filters.crewLeaderId);
  const shape = (i: ScheduleItem): BoardItem => {
    const { estimatorId: _e, customerName, ...rest } = i;
    return { ...rest, customerName: actor.role === "crew_leader" ? null : customerName };
  };
  const items = (await store.listSchedule(range)).filter(passes).map(shape);
  if (actor.role === "crew_leader") return { items, needsDate: [], needsCrew: [] };
  const open = (await store.listOpenTrades()).filter(passes);
  return {
    items,
    needsDate: open.filter((i) => i.status === "not_scheduled").map(shape),   // waiting for the estimator's date
    needsCrew: open.filter((i) => i.status === "proposed" || i.status === "not_scheduled").map(shape), // waiting for a PM to confirm
  };
}

export type { ScheduleItem };
