import type { PrismaClient } from "../../generated/prisma/client.ts";
import type { Division } from "../rules.ts";
import type { JobOverviewData, JobOverviewStore } from "./types.ts";

const UUID = /^[0-9a-f-]{36}$/i;
const dateStr = (d: Date) => d.toISOString().slice(0, 10);

export function createPrismaJobOverviewStore(db: PrismaClient): JobOverviewStore {
  return {
    async getOverview(jobId): Promise<JobOverviewData | null> {
      if (!UUID.test(jobId)) return null;
      const j = await db.job.findUnique({ where: { id: jobId }, include: { property: { include: { customer: true } } } });
      if (!j) return null;
      const [estimator, signed, payments, trades, punch, liveInvoices] = await Promise.all([
        j.estimatorId ? db.user.findUnique({ where: { id: j.estimatorId }, select: { fullName: true } }) : null,
        db.document.count({ where: { jobId, kind: "contract", status: "signed" } }),
        db.payment.findMany({ where: { jobId, voidedAt: null }, select: { amountCents: true, isDeposit: true } }),
        db.productionTrade.findMany({ where: { jobId } }),
        db.punchlistItem.groupBy({ by: ["done"], where: { jobId }, _count: { _all: true } }),
        db.invoice.count({ where: { jobId, voidedAt: null } }),
      ]);
      const cust = j.property.customer;
      const sum = (rows: { amountCents: bigint }[]) => rows.reduce((s, p) => s + Number(p.amountCents), 0);
      const punchTotal = punch.reduce((s, g) => s + g._count._all, 0);
      return {
        id: j.id, jobNumber: j.jobNumber, jobType: j.jobType, stage: j.stage, divisions: j.divisions as Division[],
        needsReview: j.needsReview, jobTypeUnconfirmed: j.jobTypeUnconfirmed, estimatorId: j.estimatorId, estimatorName: estimator?.fullName ?? null,
        productionManagerId: j.productionManagerId,
        customer: { name: `${cust.firstName} ${cust.lastName}`.trim(), phone: cust.phone?.trim() || null },
        address: { street: j.property.street, city: j.property.city, state: j.property.state, zip: j.property.zip },
        contractCents: j.contractCents === null ? null : Number(j.contractCents),
        hasSpecialOrder: j.hasSpecialOrder, depositRequiredCents: Number(j.depositRequiredCents),
        depositPaidCents: sum(payments.filter((p) => p.isDeposit)), collectedCents: sum(payments),
        contractSigned: signed > 0, materialsOrdered: j.materialsOrderedAt !== null, poReference: j.poReference,
        trades: trades.map((t) => ({
          division: t.division as Division, status: t.status, crewLeaderId: t.crewLeaderId, installDate: t.installDate ? dateStr(t.installDate) : null,
        })),
        punchTotal, punchOpen: punch.filter((g) => !g.done).reduce((s, g) => s + g._count._all, 0),
        hasLiveInvoice: liveInvoices > 0,
      };
    },

    async getOverviews(jobIds) {
      const out = new Map<string, JobOverviewData>();
      const unique = [...new Set(jobIds)].slice(0, 80);
      const rows = await Promise.all(unique.map((id) => this.getOverview(id)));
      for (const r of rows) if (r) out.set(r.id, r);
      return out;
    },

    async pmDivisions(userId) {
      if (!UUID.test(userId)) return [];
      const rows = await db.divisionManager.findMany({ where: { userId } });
      return [...new Set(rows.map((r) => r.division as Division))];
    },

    async confirmJobType(jobId, jobType) {
      if (!UUID.test(jobId)) return false;
      const r = await db.job.updateMany({ where: { id: jobId, jobTypeUnconfirmed: true }, data: { jobType, jobTypeUnconfirmed: false } });
      return r.count > 0;
    },

    async advanceStage(jobId, from, to, actorId) {
      if (!UUID.test(jobId)) return false;
      return db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM jobs WHERE id = ${jobId}::uuid FOR UPDATE`;
        const j = await tx.job.findUnique({ where: { id: jobId }, select: { stage: true } });
        if (!j || j.stage !== from) return false;
        await tx.job.update({ where: { id: jobId }, data: { stage: to as never } });
        await tx.jobStageHistory.create({ data: { jobId, fromStage: from as never, toStage: to as never, changedBy: actorId } });
        return true;
      });
    },
  };
}
