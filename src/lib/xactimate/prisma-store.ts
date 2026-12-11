import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "../../generated/prisma/client.ts";
import type { Division, XactimateSummary } from "../rules.ts";
import type { Product } from "../scopes/types.ts";
import type { LaborRate, StoredEstimate, StoredLine, XactimateStore } from "./store.ts";
import type { Mapping, MappingItem, ParseProblem } from "./types.ts";

const UUID = /^[0-9a-f-]{36}$/i;
const big = (n: number | null) => (n === null ? null : BigInt(n));
const num = (n: bigint | null) => (n === null ? null : Number(n));
const problems = (j: unknown): ParseProblem[] => (Array.isArray(j) ? (j as ParseProblem[]) : []);

type DbEstimate = Prisma.XactimateEstimateGetPayload<{ include: { lines: true } }>;

function toStored(e: DbEstimate): StoredEstimate {
  const summary: XactimateSummary = {
    lineItemTotalCents: num(e.lineItemTotalCents), materialTaxCents: num(e.materialTaxCents), overheadCents: num(e.overheadCents),
    profitCents: num(e.profitCents), rcvCents: num(e.rcvCents), depreciationCents: num(e.depreciationCents), acvCents: num(e.acvCents),
    deductibleCents: num(e.deductibleCents), netClaimCents: num(e.netClaimCents),
  };
  return {
    id: e.id, jobId: e.jobId, documentId: e.documentId, revision: e.revision, status: e.status as StoredEstimate["status"],
    estimateName: e.estimateName, priceList: e.priceList, claimNumber: e.claimNumber, summary, problems: problems(e.problems),
    importedAt: e.importedAt, appliedAt: e.appliedAt,
    lines: [...e.lines].sort((a, b) => a.sortOrder - b.sortOrder).map((l): StoredLine => ({
      id: l.id, sortOrder: l.sortOrder, lineNo: l.lineNo, section: l.section, description: l.description,
      quantity: l.quantity === null ? null : Number(l.quantity.toString()), unit: l.unit,
      unitPriceCents: num(l.unitPriceCents), taxCents: num(l.taxCents), opCents: num(l.opCents), rcvCents: num(l.rcvCents),
      depreciationCents: num(l.depreciationCents), acvCents: num(l.acvCents), note: l.note, problems: problems(l.problems),
    })),
  };
}

const summaryData = (s: XactimateSummary) => ({
  lineItemTotalCents: big(s.lineItemTotalCents), materialTaxCents: big(s.materialTaxCents), overheadCents: big(s.overheadCents),
  profitCents: big(s.profitCents), rcvCents: big(s.rcvCents), depreciationCents: big(s.depreciationCents), acvCents: big(s.acvCents),
  deductibleCents: big(s.deductibleCents), netClaimCents: big(s.netClaimCents),
});

const toMapping = (m: { matchKey: string; description: string; unit: string | null; items: unknown; noCost: boolean; updatedAt: Date }) => ({
  matchKey: m.matchKey, description: m.description, unit: m.unit, items: (Array.isArray(m.items) ? m.items : []) as MappingItem[], noCost: m.noCost, updatedAt: m.updatedAt,
});

export function createPrismaXactimateStore(db: PrismaClient): XactimateStore {
  return {
    async getJob(jobId) {
      if (!UUID.test(jobId)) return null;
      const j = await db.job.findUnique({ where: { id: jobId } });
      if (!j) return null;
      const [signed, claim] = await Promise.all([
        db.document.count({ where: { jobId, kind: "contract", status: "signed" } }),
        db.insuranceClaim.findUnique({ where: { jobId } }),
      ]);
      return {
        access: { id: j.id, stage: j.stage as never, divisions: j.divisions as Division[], estimatorId: j.estimatorId, productionManagerId: j.productionManagerId },
        jobType: j.jobType, contractSigned: signed > 0, claimNumber: claim?.claimNumber ?? null,
      };
    },

    async createImport({ jobId, userId, fileName, pdf, parsed }) {
      const id = randomUUID();
      const row = await db.$transaction(async (tx) => {
        // Serialise imports per job so two uploads cannot take the same revision number.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`xactimate:${jobId}`}))`;
        const revision = (await tx.xactimateEstimate.count({ where: { jobId } })) + 1;
        const doc = await tx.document.create({
          data: { jobId, kind: "xactimate", fileUrl: `/api/jobs/${jobId}/xactimate/${id}/pdf`, status: "draft", fileData: Buffer.from(pdf), signerEmail: null },
        });
        void fileName; // the file name is not stored: it often carries the insured's name
        await tx.xactimateEstimate.create({
          data: {
            id, jobId, documentId: doc.id, revision, claimNumber: parsed.claimNumber, estimateName: parsed.estimateName, priceList: parsed.priceList,
            ...summaryData(parsed.summary), problems: parsed.problems as unknown as Prisma.InputJsonValue, importedBy: userId,
          },
        });
        await tx.xactimateLine.createMany({
          data: parsed.lines.map((l, i) => ({
            estimateId: id, sortOrder: i, lineNo: l.lineNo, section: l.section.slice(0, 200), description: l.description.slice(0, 500),
            quantity: l.quantity, unit: l.unit, unitPriceCents: big(l.unitPriceCents), taxCents: big(l.taxCents), opCents: big(l.opCents),
            rcvCents: big(l.rcvCents), depreciationCents: big(l.depreciationCents), acvCents: big(l.acvCents), note: l.note?.slice(0, 500) ?? null,
            problems: l.problems as unknown as Prisma.InputJsonValue,
          })),
        });
        return tx.xactimateEstimate.findUniqueOrThrow({ where: { id }, include: { lines: true } });
      });
      return toStored(row);
    },

    async getEstimate(jobId, estimateId) {
      if (!UUID.test(estimateId)) return null;
      const e = await db.xactimateEstimate.findFirst({ where: { id: estimateId, jobId }, include: { lines: true } });
      return e ? toStored(e) : null;
    },

    async listEstimates(jobId) {
      const rows = await db.xactimateEstimate.findMany({ where: { jobId }, orderBy: { revision: "desc" } });
      return rows.map((e) => ({ id: e.id, revision: e.revision, status: e.status as StoredEstimate["status"], estimateName: e.estimateName, rcvCents: num(e.rcvCents), importedAt: e.importedAt }));
    },
    async latestApplied(jobId) {
      const e = await db.xactimateEstimate.findFirst({ where: { jobId, status: "applied" }, orderBy: { revision: "desc" }, include: { lines: true } });
      return e ? toStored(e) : null;
    },

    async getPdf(jobId, estimateId) {
      if (!UUID.test(estimateId)) return null;
      const e = await db.xactimateEstimate.findFirst({ where: { id: estimateId, jobId } });
      if (!e) return null;
      const d = await db.document.findFirst({ where: { id: e.documentId, jobId, kind: "xactimate" } });
      return d?.fileData ? new Uint8Array(d.fileData) : null;
    },

    async listMappings() {
      return (await db.xactimateMapping.findMany({ orderBy: { description: "asc" } })).map(toMapping);
    },
    async saveMapping(m, userId) {
      const data = { description: m.description, unit: m.unit, items: m.items as unknown as Prisma.InputJsonValue, noCost: m.noCost, updatedBy: userId, updatedAt: new Date() };
      await db.xactimateMapping.upsert({ where: { matchKey: m.matchKey }, create: { matchKey: m.matchKey, ...data }, update: data });
    },
    async deleteMapping(matchKey) {
      return (await db.xactimateMapping.deleteMany({ where: { matchKey } })).count > 0;
    },
    async listSectionTrades() {
      return (await db.xactimateSectionTrade.findMany()).map((t) => ({ matchKey: t.matchKey, division: t.division as Division }));
    },
    async listProducts() {
      const rows = await db.product.findMany({ orderBy: { name: "asc" } });
      return rows.map((p): Product => ({
        id: p.id, sku: p.pruettSku, name: p.name, unit: p.unit, retailCents: Number(p.retailCents), specialOrder: p.specialOrder,
        costCents: p.costCents === null ? null : Number(p.costCents), active: p.active, source: p.source === "pruett" ? "pruett" : "manual",
      }));
    },
    async laborRates() {
      const rows = await db.scopeTemplateLine.findMany({
        where: { kind: "labor", enabled: true, template: { ownerId: null }, description: { not: null }, unitCostCents: { not: null } },
        orderBy: [{ description: "asc" }],
      });
      const seen = new Map<string, LaborRate>();
      for (const r of rows) {
        const rate = { description: r.description!, unit: r.unit ?? "ea", unitCostCents: Number(r.unitCostCents) };
        seen.set(`${rate.description}|${rate.unit}|${rate.unitCostCents}`, rate);
      }
      return [...seen.values()];
    },
    async listJobScopes(jobId) {
      const rows = await db.scope.findMany({ where: { jobId }, include: { _count: { select: { items: true } } } });
      return rows.map((s) => ({ division: s.division as Division, tier: s.tier, pricing: s.pricing === "carrier" ? "carrier" : "margin", hasLines: s._count.items > 0 }));
    },

    async apply(a) {
      await db.$transaction(async (tx) => {
        // Only a draft can be applied, once (a second click or a second tab finds it applied).
        const res = await tx.xactimateEstimate.updateMany({
          where: { id: a.estimateId, jobId: a.jobId, status: "draft" },
          data: {
            status: "applied", estimateName: a.estimateName, claimNumber: a.claimNumber, ...summaryData(a.summary),
            problems: [], appliedBy: a.userId, appliedAt: new Date(),
          },
        });
        if (res.count === 0) throw new Error("xactimate_not_draft");
        await tx.xactimateLine.deleteMany({ where: { estimateId: a.estimateId } });
        await tx.xactimateLine.createMany({
          data: a.lines.map((l, i) => ({
            estimateId: a.estimateId, sortOrder: i, lineNo: l.lineNo, section: l.section, description: l.description, quantity: l.quantity, unit: l.unit,
            unitPriceCents: BigInt(l.unitPriceCents), taxCents: BigInt(l.taxCents), opCents: BigInt(l.opCents), rcvCents: BigInt(l.rcvCents),
            depreciationCents: BigInt(l.depreciationCents), acvCents: BigInt(l.acvCents), note: l.note,
          })),
        });
        const claim = {
          rcvCents: big(a.summary.rcvCents), acvCents: big(a.summary.acvCents), depreciationCents: big(a.summary.depreciationCents),
          ...(a.summary.deductibleCents !== null ? { deductibleCents: big(a.summary.deductibleCents) } : {}),
          ...(a.claimNumber ? { claimNumber: a.claimNumber } : {}),
        };
        await tx.insuranceClaim.upsert({ where: { jobId: a.jobId }, create: { jobId: a.jobId, ...claim }, update: claim });

        if (a.removeCarrierDivisions.length) {
          await tx.scope.deleteMany({ where: { jobId: a.jobId, pricing: "carrier", division: { in: a.removeCarrierDivisions } } });
        }
        for (const s of a.scopes ?? []) {
          const data = {
            title: s.title, targetMarginBps: 0, saleCents: BigInt(s.saleCents), costCents: BigInt(s.costCents),
            pricing: "carrier", xactimateEstimateId: a.estimateId,
          };
          const row = await tx.scope.upsert({
            where: { jobId_division_tier: { jobId: a.jobId, division: s.division, tier: s.tier } },
            create: { jobId: a.jobId, division: s.division, tier: s.tier, ...data }, update: data,
          });
          await tx.scopeItem.deleteMany({ where: { scopeId: row.id } });
          await tx.scopeItem.createMany({
            data: s.items.map((i) => ({
              scopeId: row.id, kind: i.kind, sortOrder: i.sortOrder, productId: i.productId, description: i.description, quantity: i.quantity,
              unitCostCents: BigInt(i.unitCostCents), unitPriceCents: BigInt(i.unitPriceCents), color: i.color, unit: i.unit ?? null,
            })),
          });
        }
        for (const m of a.mappings) {
          const data = { description: m.description, unit: m.unit, items: m.items as unknown as Prisma.InputJsonValue, noCost: m.noCost, updatedBy: a.userId, updatedAt: new Date() };
          await tx.xactimateMapping.upsert({ where: { matchKey: m.matchKey }, create: { matchKey: m.matchKey, ...data }, update: data });
        }
        for (const t of a.sectionTrades) {
          await tx.xactimateSectionTrade.upsert({
            where: { matchKey: t.matchKey }, create: { matchKey: t.matchKey, division: t.division, updatedBy: a.userId },
            update: { division: t.division, updatedBy: a.userId, updatedAt: new Date() },
          });
        }
        if (a.supplement) {
          await tx.supplement.create({
            data: {
              jobId: a.jobId, description: a.supplement.description.slice(0, 500), amountCents: BigInt(a.supplement.amountCents),
              status: "approved", estimateId: a.estimateId, diff: a.supplement.diff as unknown as Prisma.InputJsonValue,
            },
          });
        }
      });
    },
  };
}
