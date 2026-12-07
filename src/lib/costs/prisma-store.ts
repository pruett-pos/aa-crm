// Postgres CostStore. The unique index cost_receipts_invoice_key (supplier + invoice number, spaces and case ignored) is
// the final word on duplicates; status changes are guarded with updateMany on the expected status.
import type { PrismaClient } from "../../generated/prisma/client.ts";
import type { Division } from "../rules.ts";
import type {
  BillRow, BillStatus, CostJob, CostKind, CostPart, CostRow, CostStore, CreateResult, NewReceipt, PlannedTrade, ReceiptFields,
  ReceiptLine, ReceiptRow, ReceiptSource, ReceiptStatus, Suggestion, Supplier,
} from "./types.ts";

const UUID = /^[0-9a-f-]{36}$/i;
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (s: string | null) => (s ? new Date(`${s}T00:00:00Z`) : null);
const n = (b: bigint | number | null) => (b === null ? null : Number(b));

type ReceiptRecord = Awaited<ReturnType<PrismaClient["costReceipt"]["findUniqueOrThrow"]>>;
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; message?: string; meta?: unknown };
  return err?.code === "P2002" || err?.code === "23505" || /cost_receipts_invoice_key|unique constraint/i.test(String(err?.message ?? ""));
}

const fieldsData = (f: ReceiptFields) => ({
  supplier: f.supplier, supplierName: f.supplierName, invoiceNumber: f.invoiceNumber.trim(), invoiceDate: toDate(f.invoiceDate),
  poNumber: f.poNumber, jobReference: f.jobReference, shipTo: f.shipTo, customerName: f.customerName,
  subtotalCents: BigInt(f.subtotalCents), taxCents: BigInt(f.taxCents), totalCents: BigInt(f.totalCents), kindHint: f.kindHint,
});

export function createPrismaCostStore(db: PrismaClient): CostStore {
  async function lines(receiptId: string): Promise<ReceiptLine[]> {
    const rows = await db.jobCostLine.findMany({ where: { receiptId }, orderBy: { sortOrder: "asc" } });
    return rows.map((l) => ({ sku: l.sku, description: l.description, quantity: l.quantity === null ? null : Number(l.quantity), unit: l.unit, unitCostCents: n(l.unitCostCents), amountCents: Number(l.amountCents) }));
  }

  const row = (r: ReceiptRecord, ls: ReceiptLine[]): ReceiptRow => ({
    id: r.id, supplier: r.supplier as Supplier, supplierName: r.supplierName, invoiceNumber: r.invoiceNumber, invoiceDate: day(r.invoiceDate),
    poNumber: r.poNumber, jobReference: r.jobReference, shipTo: r.shipTo, customerName: r.customerName,
    subtotalCents: Number(r.subtotalCents), taxCents: Number(r.taxCents), totalCents: Number(r.totalCents), kindHint: (r.kindHint as CostKind | null) ?? null,
    source: r.source as ReceiptSource, status: r.status as ReceiptStatus, hasFile: r.fileData !== null, fileMime: r.fileMime, emailMessageId: r.emailMessageId,
    suggestedDivision: (r.suggestedDivision as Division | null) ?? null, matchConfidence: r.matchConfidence, matchReason: r.matchReason,
    suggestions: (r.suggestions as Suggestion[]) ?? [], reviewNote: r.reviewNote, createdBy: r.createdBy, reviewedBy: r.reviewedBy, createdAt: r.createdAt, lines: ls,
  });

  async function addCosts(tx: Tx, receiptId: string, parts: CostPart[], by: string | null) {
    for (const p of parts) {
      await tx.jobCost.create({ data: { receiptId, jobId: p.jobId, division: p.division, kind: p.kind, subtotalCents: BigInt(p.subtotalCents), taxCents: BigInt(p.taxCents), totalCents: BigInt(p.totalCents), appliedBy: by } });
    }
    await tx.jobCostBill.upsert({ where: { receiptId }, create: { receiptId }, update: {} });
  }

  async function voidCosts(tx: Tx, receiptId: string, by: string, reason: string) {
    await tx.jobCost.updateMany({ where: { receiptId, status: "applied" }, data: { status: "void", voidedBy: by, voidedAt: new Date(), voidReason: reason, updatedAt: new Date() } });
  }

  return {
    async job(jobId): Promise<CostJob | null> {
      if (!UUID.test(jobId)) return null;
      const j = await db.job.findUnique({ where: { id: jobId }, include: { property: { select: { customerId: true } } } });
      if (!j) return null;
      return {
        id: j.id, jobNumber: j.jobNumber, stage: j.stage, divisions: j.divisions as Division[], estimatorId: j.estimatorId,
        productionManagerId: j.productionManagerId, contractCents: n(j.contractCents), customerId: j.property.customerId,
      };
    },
    async pmDivisions(userId) {
      if (!UUID.test(userId)) return [];
      return [...new Set((await db.divisionManager.findMany({ where: { userId } })).map((r) => r.division as Division))];
    },
    async planned(jobId): Promise<PlannedTrade[]> {
      if (!UUID.test(jobId)) return [];
      const rows = await db.$queryRaw<{ division: string; kind: string; cents: bigint }[]>`
        SELECT s.division::text AS division, i.kind, COALESCE(sum(round(i.quantity * i.unit_cost_cents)), 0)::bigint AS cents
        FROM scopes s JOIN scope_items i ON i.scope_id = s.id
        WHERE s.job_id = ${jobId}::uuid AND s.selected
        GROUP BY s.division, i.kind`;
      const out = new Map<string, PlannedTrade>();
      for (const r of rows) {
        const t = out.get(r.division) ?? { division: r.division as Division, materialCents: 0, laborCents: 0, otherCents: 0 };
        if (r.kind === "material") t.materialCents += Number(r.cents);
        else if (r.kind === "labor") t.laborCents += Number(r.cents);
        else t.otherCents += Number(r.cents);
        out.set(r.division, t);
      }
      return [...out.values()];
    },
    async jobCosts(jobId): Promise<CostRow[]> {
      if (!UUID.test(jobId)) return [];
      const costs = await db.jobCost.findMany({ where: { jobId }, orderBy: { createdAt: "asc" } });
      const receipts = await db.costReceipt.findMany({
        where: { id: { in: [...new Set(costs.map((c) => c.receiptId))] } },
        select: { id: true, supplierName: true, invoiceNumber: true, invoiceDate: true, source: true, fileMime: true },
      });
      const byId = new Map(receipts.map((r) => [r.id, r]));
      const billStatus = new Map((await db.jobCostBill.findMany({ where: { receiptId: { in: receipts.map((r) => r.id) } }, select: { receiptId: true, status: true } })).map((b) => [b.receiptId, b.status as BillStatus]));
      const userIds = [...new Set(costs.flatMap((c) => (c.appliedBy ? [c.appliedBy] : [])))];
      const names = new Map((await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
      return costs.map((c) => {
        const r = byId.get(c.receiptId)!;
        return {
          id: c.id, receiptId: c.receiptId, jobId: c.jobId, division: c.division as Division, kind: c.kind as CostKind,
          subtotalCents: Number(c.subtotalCents), taxCents: Number(c.taxCents), totalCents: Number(c.totalCents), status: c.status as "applied" | "void",
          appliedBy: c.appliedBy, appliedByName: c.appliedBy ? names.get(c.appliedBy) ?? null : null, voidReason: c.voidReason, createdAt: c.createdAt,
          receipt: { supplierName: r.supplierName, invoiceNumber: r.invoiceNumber, invoiceDate: day(r.invoiceDate), hasFile: r.fileMime !== null, source: r.source as ReceiptSource, billStatus: billStatus.get(r.id) ?? null },
        };
      });
    },

    async findReceipt(supplier, invoiceNumber) {
      const rows = await db.$queryRaw<{ id: string; status: string }[]>`
        SELECT id, status FROM cost_receipts
        WHERE supplier = ${supplier} AND lower(regexp_replace(invoice_number, '\\s', '', 'g')) = lower(regexp_replace(${invoiceNumber}, '\\s', '', 'g'))`;
      return rows[0] ? { id: rows[0].id, status: rows[0].status as ReceiptStatus } : null;
    },
    async receipt(id) {
      if (!UUID.test(id)) return null;
      const r = await db.costReceipt.findUnique({ where: { id } });
      return r ? row(r, await lines(id)) : null;
    },
    async receiptFile(id) {
      if (!UUID.test(id)) return null;
      const r = await db.costReceipt.findUnique({ where: { id }, select: { fileData: true, fileMime: true, fileName: true } });
      return r?.fileData ? { data: new Uint8Array(r.fileData), mime: r.fileMime ?? "application/octet-stream", name: r.fileName ?? "receipt" } : null;
    },
    async receiptJobIds(id) {
      if (!UUID.test(id)) return [];
      return [...new Set((await db.jobCost.findMany({ where: { receiptId: id }, select: { jobId: true } })).map((c) => c.jobId))];
    },
    async receiptsToReview() {
      const rows = await db.costReceipt.findMany({ where: { status: "needs_review" }, orderBy: { createdAt: "asc" }, take: 500 });
      return Promise.all(rows.map(async (r) => row(r, await lines(r.id))));
    },

    async reviewSummaries() {
      const rows = await db.costReceipt.findMany({
        where: { status: "needs_review" }, orderBy: { createdAt: "asc" }, take: 500,
        select: { id: true, supplierName: true, invoiceNumber: true, totalCents: true, suggestedDivision: true, createdAt: true },
      });
      return rows.map((r) => ({ ...r, totalCents: Number(r.totalCents), suggestedDivision: (r.suggestedDivision as Division | null) ?? null }));
    },

    async createReceipt(r: NewReceipt, parts: CostPart[], appliedBy): Promise<CreateResult> {
      const existing = await this.findReceipt(r.supplier, r.invoiceNumber);
      if (existing) return { ok: false, reason: "duplicate", existingId: existing.id };
      try {
        const id = await db.$transaction(async (tx) => {
          const created = await tx.costReceipt.create({
            data: {
              ...fieldsData(r), source: r.source, fileData: r.file ? Buffer.from(r.file.data) : null, fileMime: r.file?.mime ?? null, fileName: r.file?.name ?? null,
              emailMessageId: r.emailMessageId, status: parts.length ? "applied" : "needs_review", suggestedDivision: r.suggestedDivision,
              matchConfidence: r.matchConfidence, matchReason: r.matchReason, suggestions: r.suggestions as object[], extraction: (r.extraction ?? undefined) as object | undefined,
              createdBy: r.createdBy, reviewedBy: parts.length ? appliedBy : null, reviewedAt: parts.length && appliedBy ? new Date() : null,
            },
          });
          if (r.lines.length) {
            await tx.jobCostLine.createMany({
              data: r.lines.map((l, i) => ({ receiptId: created.id, sortOrder: i, sku: l.sku, description: l.description, quantity: l.quantity, unit: l.unit, unitCostCents: l.unitCostCents === null ? null : BigInt(l.unitCostCents), amountCents: BigInt(l.amountCents) })),
            });
          }
          if (parts.length) await addCosts(tx, created.id, parts, appliedBy);
          return created.id;
        });
        return { ok: true, receiptId: id };
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        const again = await this.findReceipt(r.supplier, r.invoiceNumber);
        return { ok: false, reason: "duplicate", existingId: again?.id ?? "" };
      }
    },
    async applyReceipt(id, fields, parts, reviewerId) {
      if (!UUID.test(id)) return false;
      try {
        return await db.$transaction(async (tx) => {
          const moved = await tx.costReceipt.updateMany({
            where: { id, status: "needs_review" },
            data: { ...(fields ? fieldsData(fields) : {}), status: "applied", reviewedBy: reviewerId, reviewedAt: new Date(), updatedAt: new Date() },
          });
          if (moved.count !== 1) return false;
          await addCosts(tx, id, parts, reviewerId);
          return true;
        });
      } catch (e) {
        if (isUniqueViolation(e)) return false;
        throw e;
      }
    },
    async closeReceipt(id, to, reviewerId, note) {
      if (!UUID.test(id)) return false;
      const r = await db.costReceipt.updateMany({ where: { id, status: "needs_review" }, data: { status: to, reviewNote: note, reviewedBy: reviewerId, reviewedAt: new Date(), updatedAt: new Date() } });
      return r.count === 1;
    },
    async reallocate(id, parts, actorId, reason) {
      if (!UUID.test(id)) return false;
      return db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM cost_receipts WHERE id = ${id}::uuid FOR UPDATE`;
        const r = await tx.costReceipt.findUnique({ where: { id }, select: { status: true } });
        const bill = await tx.jobCostBill.findUnique({ where: { receiptId: id } });
        if (r?.status !== "applied" || (bill && (bill.qboBillId !== null || bill.status === "done" || bill.status === "pending" || bill.status === "void_needed"))) return false;
        await voidCosts(tx, id, actorId, reason);
        await addCosts(tx, id, parts, actorId);
        return true;
      });
    },
    async voidApplied(id, actorId, reason) {
      if (!UUID.test(id)) return { ok: false, billFlagged: false };
      return db.$transaction(async (tx) => {
        const moved = await tx.costReceipt.updateMany({ where: { id, status: "applied" }, data: { status: "void", reviewNote: reason, updatedAt: new Date() } });
        if (moved.count !== 1) return { ok: false, billFlagged: false };
        await voidCosts(tx, id, actorId, reason);
        const bill = await tx.jobCostBill.findUnique({ where: { receiptId: id } });
        if (!bill) return { ok: true, billFlagged: false };
        const flagged = bill.qboBillId !== null;
        await tx.jobCostBill.update({ where: { receiptId: id }, data: { status: flagged ? "void_needed" : "voided", updatedAt: new Date() } });
        return { ok: true, billFlagged: flagged };
      });
    },

    async bills(statuses: BillStatus[]): Promise<BillRow[]> {
      const bills = await db.jobCostBill.findMany({ where: { status: { in: statuses } }, orderBy: { createdAt: "asc" }, take: 200 });
      const out: BillRow[] = [];
      for (const b of bills) {
        const r = await db.costReceipt.findUnique({ where: { id: b.receiptId } });
        if (!r) continue;
        const costs = await db.jobCost.findMany({ where: { receiptId: b.receiptId } });
        const jobs = await db.job.findMany({ where: { id: { in: costs.map((c) => c.jobId) } }, select: { id: true, property: { select: { customerId: true } } } });
        const cust = new Map(jobs.map((j) => [j.id, j.property.customerId]));
        out.push({
          receiptId: b.receiptId, status: b.status as BillStatus, requestId: b.requestId, qboBillId: b.qboBillId, attempts: b.attempts, lastError: b.lastError,
          supplier: r.supplier as Supplier, supplierName: r.supplierName, invoiceNumber: r.invoiceNumber, invoiceDate: day(r.invoiceDate), totalCents: Number(r.totalCents),
          parts: costs.map((c) => ({ jobId: c.jobId, customerId: cust.get(c.jobId) ?? "", division: c.division as Division, kind: c.kind as CostKind, totalCents: Number(c.totalCents), status: c.status as "applied" | "void" })),
          file: r.fileData ? { data: new Uint8Array(r.fileData), mime: r.fileMime ?? "application/pdf", name: r.fileName ?? "receipt" } : null,
        });
      }
      return out;
    },
    async updateBill(receiptId, p) {
      await db.jobCostBill.update({
        where: { receiptId },
        data: {
          status: p.status, ...(p.qboBillId !== undefined ? { qboBillId: p.qboBillId } : {}), ...(p.lastError !== undefined ? { lastError: p.lastError } : {}),
          ...(p.attemptsDelta ? { attempts: { increment: p.attemptsDelta } } : {}), updatedAt: new Date(),
        },
      });
    },
    async costAccounts() {
      const rows = await db.costKindAccount.findMany();
      return Object.fromEntries(rows.map((r) => [r.kind, r.qboAccountName])) as Partial<Record<CostKind, string>>;
    },
    async setCostAccount(kind, name, actorId) {
      await db.costKindAccount.upsert({ where: { kind }, create: { kind, qboAccountName: name, updatedBy: actorId }, update: { qboAccountName: name, updatedBy: actorId, updatedAt: new Date() } });
    },
  };
}
