import { Prisma, type PrismaClient } from "../../generated/prisma/client.ts";
import { autoSpecProblem, cleanAutoSpec } from "../estimating/templates.ts";
import { familyEntries } from "../catalog/families.ts";
import type { Division, Stage } from "../rules.ts";
import type {
  ComputedScope, JobAccess, JobSummary, LineKind, Product, ScopeStore, StoredScope, Tier,
} from "./types.ts";

type DbItem = {
  id: string; kind: string; sortOrder: number; productId: string | null; description: string;
  quantity: { toString(): string }; unitCostCents: bigint; unitPriceCents: bigint; color: string | null;
  unit: string | null; autoSpec?: unknown; qtyManual?: boolean; familyId?: string | null; pickedProductId?: string | null;
};
type DbScope = {
  id: string; division: string; selected: boolean; tier: string; title: string; saleCents: bigint; costCents: bigint;
  targetMarginBps: number; items: DbItem[]; pricing?: string;
};

export function toStored(s: DbScope): StoredScope {
  const saleCents = Number(s.saleCents);
  const costCents = Number(s.costCents);
  return {
    id: s.id, division: s.division as Division, selected: s.selected, tier: s.tier as Tier, title: s.title, targetMarginBps: s.targetMarginBps,
    saleCents, costCents, pricing: s.pricing === "carrier" ? "carrier" : "margin",
    marginBps: saleCents > 0 ? Math.round(((saleCents - costCents) * 10000) / saleCents) : 0,
    items: [...s.items].sort((a, b) => a.sortOrder - b.sortOrder).map((i) => ({
      id: i.id, kind: i.kind as LineKind, sortOrder: i.sortOrder, productId: i.productId,
      familyId: i.familyId ?? null, pickedProductId: i.pickedProductId ?? null,
      description: i.description, quantity: Number(i.quantity.toString()),
      unitCostCents: Number(i.unitCostCents), unitPriceCents: Number(i.unitPriceCents), color: i.color, unit: i.unit,
      auto: autoSpecProblem(i.autoSpec) ? null : cleanAutoSpec(i.autoSpec), manual: i.qtyManual === true && !autoSpecProblem(i.autoSpec),
    })),
  };
}

export function createPrismaScopeStore(db: PrismaClient): ScopeStore {
  return {
    async getJob(jobId) {
      // Reject malformed ids here so they return "not found" instead of a database error.
      if (!/^[0-9a-f-]{36}$/i.test(jobId)) return null;
      const j = await db.job.findUnique({ where: { id: jobId } });
      if (!j) return null;
      const job: JobAccess = {
        id: j.id, stage: j.stage as Stage, divisions: j.divisions as Division[],
        estimatorId: j.estimatorId, productionManagerId: j.productionManagerId,
      };
      return job;
    },
    async listJobs() {
      const rows = await db.job.findMany({ orderBy: { jobNumber: "desc" }, take: 200 });
      return rows.map((j): JobSummary => ({
        id: j.id, jobNumber: j.jobNumber, jobType: j.jobType, stage: j.stage as Stage,
        divisions: j.divisions as Division[], estimatorId: j.estimatorId,
        productionManagerId: j.productionManagerId,
      }));
    },
    async divisionManagerIds(divisions) {
      const rows = await db.divisionManager.findMany({ where: { division: { in: divisions } } });
      return rows.map((r) => r.userId);
    },
    async divisionsManagedBy(userId) {
      if (!/^[0-9a-f-]{36}$/i.test(userId)) return [];
      const rows = await db.divisionManager.findMany({ where: { userId } });
      return [...new Set(rows.map((r) => r.division as Division))];
    },
    async getEstimatorOwnTruck(userId) {
      const u = await db.user.findUnique({ where: { id: userId } });
      return u?.ownTruck ?? false;
    },
    async listProducts() {
      const rows = await db.product.findMany({ orderBy: { name: "asc" } });
      return rows.map((p): Product => ({
        id: p.id, sku: p.pruettSku, name: p.name, unit: p.unit,
        retailCents: Number(p.retailCents), specialOrder: p.specialOrder,
        costCents: p.costCents === null ? null : Number(p.costCents), active: p.active, source: p.source === "pruett" ? "pruett" : "manual",
        familyId: p.familyId,
      }));
    },
    async listFamilies() {
      const [families, products] = await Promise.all([
        db.productFamily.findMany({ orderBy: { name: "asc" } }),
        db.product.findMany({ where: { familyId: { not: null } } }),
      ]);
      return familyEntries(families, products.map((p) => ({
        id: p.id, sku: p.pruettSku, name: p.name, unit: p.unit, retailCents: Number(p.retailCents), specialOrder: p.specialOrder,
        costCents: p.costCents === null ? null : Number(p.costCents), active: p.active, familyId: p.familyId,
      })));
    },
    async listScopes(jobId) {
      const rows = await db.scope.findMany({ where: { jobId }, include: { items: true } });
      const order: Tier[] = ["good", "better", "best"];
      return rows.map(toStored).sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier));
      // (callers group by division; tiers are ordered good, better, best within each)
    },
    async saveScope(jobId, scope: ComputedScope) {
      const saved = await db.$transaction(async (tx) => {
        const row = await tx.scope.upsert({
          where: { jobId_division_tier: { jobId, division: scope.division, tier: scope.tier } },
          create: {
            jobId, division: scope.division, tier: scope.tier, title: scope.title, targetMarginBps: scope.targetMarginBps,
            saleCents: BigInt(scope.saleCents), costCents: BigInt(scope.costCents), pricing: scope.pricing ?? "margin",
          },
          update: {
            title: scope.title, targetMarginBps: scope.targetMarginBps,
            saleCents: BigInt(scope.saleCents), costCents: BigInt(scope.costCents), pricing: scope.pricing ?? "margin",
            // A package saved from the builder is no longer the imported estimate.
            ...(scope.pricing === "carrier" ? {} : { xactimateEstimateId: null }),
          },
        });
        await tx.scopeItem.deleteMany({ where: { scopeId: row.id } });
        await tx.scopeItem.createMany({
          data: scope.items.map((i) => ({
            scopeId: row.id, kind: i.kind, sortOrder: i.sortOrder, productId: i.productId, familyId: i.familyId ?? null,
            description: i.description, quantity: i.quantity,
            unitCostCents: BigInt(i.unitCostCents), unitPriceCents: BigInt(i.unitPriceCents), color: i.color, unit: i.unit ?? null,
            autoSpec: i.auto ? (i.auto as object) : Prisma.DbNull, qtyManual: i.auto ? i.manual === true : false,
          })),
        });
        return tx.scope.findUniqueOrThrow({ where: { id: row.id }, include: { items: true } });
      });
      return toStored(saved);
    },
  };
}
