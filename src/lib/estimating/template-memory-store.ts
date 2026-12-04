import type { NewTemplate, TemplateInput, TemplateStore } from "./template-service.ts";
import { TemplateError } from "./template-service.ts";
import type { Template } from "./templates.ts";

/** In-memory templates for tests. Not used by the app. */
export class MemoryTemplateStore implements TemplateStore {
  templates: Template[] = [];
  userNames = new Map<string, string>();
  now: () => Date = () => new Date();
  private n = 0;

  private copy = (t: Template): Template => ({ ...t, ownerName: t.ownerId ? this.userNames.get(t.ownerId) ?? null : null, lines: t.lines.map((l) => ({ ...l, auto: l.auto ? { ...l.auto } : null })) });
  private clearBallpark(exceptId?: string) {
    for (const t of this.templates) if (t.id !== exceptId) t.ballparkDefault = false;
  }

  async list() { return this.templates.map(this.copy); }
  async get(id: string) { const t = this.templates.find((x) => x.id === id); return t ? this.copy(t) : null; }
  async create(t: NewTemplate) {
    if (t.ballparkDefault) this.clearBallpark();
    const now = this.now();
    const id = `t${++this.n}`;
    const rec: Template = {
      id, name: t.name, division: t.division, ownerId: t.ownerId, tiered: t.tiered, notes: t.notes, ballparkDefault: t.ballparkDefault, source: t.source,
      createdBy: t.createdBy, createdAt: now, updatedAt: now, promotedBy: null, promotedAt: null,
      lines: t.lines.map((l, i) => ({ ...l, id: `${id}-l${i + 1}` })),
    };
    this.templates.push(rec);
    return this.copy(rec);
  }
  async update(id: string, t: TemplateInput) {
    const rec = this.templates.find((x) => x.id === id);
    if (!rec) throw new TemplateError("not_found");
    if (t.ballparkDefault) this.clearBallpark(id);
    Object.assign(rec, { name: t.name, division: t.division, tiered: t.tiered, notes: t.notes, ballparkDefault: t.ballparkDefault, updatedAt: this.now() });
    rec.lines = t.lines.map((l, i) => ({ ...l, id: `${id}-l${i + 1}` }));
    return this.copy(rec);
  }
  async remove(id: string) {
    if (!this.templates.some((x) => x.id === id)) throw new TemplateError("not_found");
    this.templates = this.templates.filter((x) => x.id !== id);
  }
  async promote(id: string, userId: string, at: Date) {
    const rec = this.templates.find((x) => x.id === id);
    if (!rec) throw new TemplateError("not_found");
    Object.assign(rec, { ownerId: null, promotedBy: userId, promotedAt: at });
    return this.copy(rec);
  }
  async ballparkTemplate() {
    const t = this.templates.find((x) => x.ballparkDefault && x.ownerId === null && x.division === "roofing");
    return t ? this.copy(t) : null;
  }
}
