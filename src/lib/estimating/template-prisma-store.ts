import type { PrismaClient } from "../../generated/prisma/client.ts";
import type { Division } from "../rules.ts";
import type { Tier } from "../scopes/types.ts";
import type { NewTemplate, TemplateInput, TemplateStore } from "./template-service.ts";
import { TemplateError } from "./template-service.ts";
import { isMeasureKey, type QtyMode, type Template, type TemplateLine } from "./templates.ts";

const UUID = /^[0-9a-f-]{36}$/i;
const num = (d: { toString(): string } | null) => (d === null ? null : Number(d.toString()));

type Row = {
  id: string; name: string; division: string; ownerId: string | null; tiered: boolean; notes: string | null; ballparkDefault: boolean;
  source: string | null; createdBy: string | null; createdAt: Date; updatedAt: Date; promotedBy: string | null; promotedAt: Date | null;
  lines: {
    id: string; tier: string | null; sortOrder: number; enabled: boolean; kind: string; productId: string | null; familyId?: string | null; description: string | null;
    unit: string | null; unitCostCents: bigint | null; qtyMode: string; measureKey: string | null; factor: { toString(): string } | null;
    factorOp: string; wasteBps: number; rounding: string; fixedQty: { toString(): string } | null;
  }[];
};

function toTemplate(r: Row, names: Map<string, string>): Template {
  return {
    id: r.id, name: r.name, division: r.division as Division, ownerId: r.ownerId, ownerName: r.ownerId ? names.get(r.ownerId) ?? null : null,
    tiered: r.tiered, notes: r.notes, ballparkDefault: r.ballparkDefault, source: r.source, createdBy: r.createdBy,
    createdAt: r.createdAt, updatedAt: r.updatedAt, promotedBy: r.promotedBy, promotedAt: r.promotedAt,
    lines: [...r.lines].sort((a, b) => a.sortOrder - b.sortOrder).map((l): TemplateLine => {
      const factor = num(l.factor);
      const measure = l.qtyMode === "measure" && isMeasureKey(l.measureKey) && factor !== null;
      return {
        id: l.id, tier: (l.tier as Tier | null) ?? null, sortOrder: l.sortOrder, enabled: l.enabled, kind: l.kind as TemplateLine["kind"],
        productId: l.productId, ...(l.familyId ? { familyId: l.familyId } : {}), description: l.description, unit: l.unit, unitCostCents: l.unitCostCents === null ? null : Number(l.unitCostCents),
        qtyMode: (measure || l.qtyMode !== "measure" ? l.qtyMode : "site") as QtyMode,
        auto: measure
          ? { measureKey: l.measureKey as never, factor: factor!, factorOp: l.factorOp === "covers" ? "covers" : "per", wasteBps: l.wasteBps, rounding: l.rounding === "two_decimals" ? "two_decimals" : "up" }
          : null,
        fixedQty: num(l.fixedQty),
      };
    }),
  };
}

const lineData = (t: TemplateInput) => t.lines.map((l) => ({
  tier: l.tier, sortOrder: l.sortOrder, enabled: l.enabled, kind: l.kind, productId: l.productId, familyId: l.familyId ?? null, description: l.description, unit: l.unit,
  unitCostCents: l.unitCostCents === null ? null : BigInt(l.unitCostCents), qtyMode: l.qtyMode,
  measureKey: l.auto?.measureKey ?? null, factor: l.auto?.factor ?? null, factorOp: l.auto?.factorOp ?? "per",
  wasteBps: l.auto?.wasteBps ?? 0, rounding: l.auto?.rounding ?? "up", fixedQty: l.fixedQty,
}));

export function createPrismaTemplateStore(db: PrismaClient): TemplateStore {
  const ownerNames = async (rows: Row[]) => {
    const ids = [...new Set(rows.map((r) => r.ownerId).filter((x): x is string => !!x))];
    if (ids.length === 0) return new Map<string, string>();
    const users = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true, email: true } });
    return new Map(users.map((u) => [u.id, u.fullName || u.email]));
  };
  const one = async (id: string) => {
    const r = await db.scopeTemplate.findUnique({ where: { id }, include: { lines: true } });
    return r ? toTemplate(r, await ownerNames([r])) : null;
  };

  return {
    async list() {
      const rows = await db.scopeTemplate.findMany({ include: { lines: true }, orderBy: { name: "asc" } });
      const names = await ownerNames(rows);
      return rows.map((r) => toTemplate(r, names));
    },
    async get(id) {
      return UUID.test(id) ? one(id) : null;
    },
    async create(t: NewTemplate) {
      const id = await db.$transaction(async (tx) => {
        if (t.ballparkDefault) await tx.scopeTemplate.updateMany({ where: { ballparkDefault: true }, data: { ballparkDefault: false } });
        const row = await tx.scopeTemplate.create({
          data: {
            name: t.name, division: t.division, ownerId: t.ownerId, tiered: t.tiered, notes: t.notes, ballparkDefault: t.ballparkDefault,
            source: t.source, createdBy: t.createdBy, lines: { create: lineData(t) },
          },
        });
        return row.id;
      });
      return (await one(id))!;
    },
    async update(id, t) {
      if (!UUID.test(id)) throw new TemplateError("not_found");
      await db.$transaction(async (tx) => {
        if (t.ballparkDefault) await tx.scopeTemplate.updateMany({ where: { ballparkDefault: true, NOT: { id } }, data: { ballparkDefault: false } });
        await tx.scopeTemplate.update({ where: { id }, data: { name: t.name, division: t.division, tiered: t.tiered, notes: t.notes, ballparkDefault: t.ballparkDefault } });
        await tx.scopeTemplateLine.deleteMany({ where: { templateId: id } });
        await tx.scopeTemplateLine.createMany({ data: lineData(t).map((l) => ({ ...l, templateId: id })) });
      });
      return (await one(id))!;
    },
    async remove(id) {
      if (!UUID.test(id)) throw new TemplateError("not_found");
      await db.scopeTemplate.delete({ where: { id } });
    },
    async promote(id, userId, at) {
      await db.scopeTemplate.update({ where: { id }, data: { ownerId: null, promotedBy: userId, promotedAt: at } });
      return (await one(id))!;
    },
    async ballparkTemplate() {
      const r = await db.scopeTemplate.findFirst({ where: { ballparkDefault: true, ownerId: null, division: "roofing" }, include: { lines: true } });
      return r ? toTemplate(r, new Map()) : null;
    },
  };
}
