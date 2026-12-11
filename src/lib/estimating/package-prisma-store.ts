import type { PrismaClient } from "../../generated/prisma/client.ts";
import type { Division } from "../rules.ts";
import type { NewPackage, PackageData, PackageStore, TemplatePackage } from "./package-service.ts";
import { sortItems } from "./package-service.ts";
import { TemplateError } from "./template-service.ts";

const UUID = /^[0-9a-f-]{36}$/i;
const include = { items: { include: { template: { select: { name: true, tiered: true, ownerId: true } } } } } as const;

type Row = {
  id: string; name: string; notes: string | null; ownerId: string | null; createdBy: string | null; createdAt: Date; updatedAt: Date;
  promotedBy: string | null; promotedAt: Date | null;
  items: { templateId: string; division: string; sortOrder: number; template: { name: string; tiered: boolean; ownerId: string | null } }[];
};

function toPackage(r: Row, names: Map<string, string>): TemplatePackage {
  return {
    id: r.id, name: r.name, notes: r.notes, ownerId: r.ownerId, ownerName: r.ownerId ? names.get(r.ownerId) ?? null : null,
    createdBy: r.createdBy, createdAt: r.createdAt, updatedAt: r.updatedAt, promotedBy: r.promotedBy, promotedAt: r.promotedAt,
    items: sortItems(r.items.map((i) => ({
      templateId: i.templateId, division: i.division as Division, templateName: i.template.name, tiered: i.template.tiered, templateOwnerId: i.template.ownerId,
    }))),
  };
}

const itemData = (p: PackageData) => p.items.map((i, n) => ({ templateId: i.templateId, division: i.division, sortOrder: (n + 1) * 10 }));

export function createPrismaPackageStore(db: PrismaClient): PackageStore {
  const ownerNames = async (rows: Row[]) => {
    const ids = [...new Set(rows.map((r) => r.ownerId).filter((x): x is string => !!x))];
    if (ids.length === 0) return new Map<string, string>();
    const users = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true, email: true } });
    return new Map(users.map((u) => [u.id, u.fullName || u.email]));
  };
  const one = async (id: string) => {
    const r = await db.templatePackage.findUnique({ where: { id }, include });
    return r ? toPackage(r, await ownerNames([r])) : null;
  };

  return {
    async list() {
      const rows = await db.templatePackage.findMany({ include, orderBy: { name: "asc" } });
      const names = await ownerNames(rows);
      return rows.map((r) => toPackage(r, names));
    },
    async get(id) {
      return UUID.test(id) ? one(id) : null;
    },
    async create(p: NewPackage) {
      const row = await db.templatePackage.create({
        data: { name: p.name, notes: p.notes, ownerId: p.ownerId, createdBy: p.createdBy, items: { create: itemData(p) } },
      });
      return (await one(row.id))!;
    },
    async update(id, p) {
      if (!UUID.test(id)) throw new TemplateError("not_found");
      await db.$transaction(async (tx) => {
        await tx.templatePackage.update({ where: { id }, data: { name: p.name, notes: p.notes } });
        await tx.templatePackageItem.deleteMany({ where: { packageId: id } });
        await tx.templatePackageItem.createMany({ data: itemData(p).map((i) => ({ ...i, packageId: id })) });
      });
      return (await one(id))!;
    },
    async remove(id) {
      if (!UUID.test(id)) throw new TemplateError("not_found");
      await db.templatePackage.delete({ where: { id } });
    },
    async promote(id, userId, at) {
      await db.templatePackage.update({ where: { id }, data: { ownerId: null, promotedBy: userId, promotedAt: at } });
      return (await one(id))!;
    },
    async usingTemplate(templateId) {
      if (!UUID.test(templateId)) return [];
      return db.templatePackage.findMany({ where: { items: { some: { templateId } } }, select: { id: true, name: true, ownerId: true }, orderBy: { name: "asc" } });
    },
  };
}
