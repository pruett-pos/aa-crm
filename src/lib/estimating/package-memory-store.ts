import type { NewPackage, PackageData, PackageStore, TemplatePackage } from "./package-service.ts";
import { TemplateError } from "./template-service.ts";
import type { MemoryTemplateStore } from "./template-memory-store.ts";

type Rec = Omit<TemplatePackage, "items" | "ownerName"> & { items: PackageData["items"] };

/** In-memory packages for tests. Not used by the app. Template names and owners come from the template store. */
export class MemoryPackageStore implements PackageStore {
  packages: Rec[] = [];
  userNames = new Map<string, string>();
  now: () => Date = () => new Date();
  private n = 0;
  templates: MemoryTemplateStore;
  constructor(templates: MemoryTemplateStore) {
    this.templates = templates;
    // Like the database's ON DELETE RESTRICT: a template a package uses can't be removed.
    const remove = templates.remove.bind(templates);
    templates.remove = async (id: string) => {
      if (this.packages.some((p) => p.items.some((i) => i.templateId === id))) throw new Error("template is used by a package");
      return remove(id);
    };
  }

  private view = (r: Rec): TemplatePackage => ({
    ...r,
    ownerName: r.ownerId ? this.userNames.get(r.ownerId) ?? null : null,
    items: r.items.map((i) => {
      const t = this.templates.templates.find((x) => x.id === i.templateId)!;
      return { templateId: i.templateId, division: i.division, templateName: t.name, tiered: t.tiered, templateOwnerId: t.ownerId };
    }),
  });
  private find(id: string) {
    const r = this.packages.find((x) => x.id === id);
    if (!r) throw new TemplateError("not_found");
    return r;
  }
  private checkOnePerTrade(items: PackageData["items"]) {
    if (new Set(items.map((i) => i.division)).size !== items.length) throw new Error("duplicate key value violates unique constraint");
  }

  async list() { return this.packages.map(this.view); }
  async get(id: string) { const r = this.packages.find((x) => x.id === id); return r ? this.view(r) : null; }
  async create(p: NewPackage) {
    this.checkOnePerTrade(p.items);
    const now = this.now();
    const rec: Rec = { id: `p${++this.n}`, name: p.name, notes: p.notes, ownerId: p.ownerId, createdBy: p.createdBy, createdAt: now, updatedAt: now, promotedBy: null, promotedAt: null, items: p.items.map((i) => ({ ...i })) };
    this.packages.push(rec);
    return this.view(rec);
  }
  async update(id: string, p: PackageData) {
    this.checkOnePerTrade(p.items);
    const rec = this.find(id);
    Object.assign(rec, { name: p.name, notes: p.notes, items: p.items.map((i) => ({ ...i })), updatedAt: this.now() });
    return this.view(rec);
  }
  async remove(id: string) { this.find(id); this.packages = this.packages.filter((x) => x.id !== id); }
  async promote(id: string, userId: string, at: Date) {
    const rec = this.find(id);
    Object.assign(rec, { ownerId: null, promotedBy: userId, promotedAt: at });
    return this.view(rec);
  }
  async usingTemplate(templateId: string) {
    return this.packages.filter((p) => p.items.some((i) => i.templateId === templateId)).map((p) => ({ id: p.id, name: p.name, ownerId: p.ownerId }));
  }
}
