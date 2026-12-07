import { getDb } from "../db.ts";
import { recordAudit } from "../audit/index.ts";
import type { AuthUser } from "../auth/store.ts";
import { getScopeStore } from "../scopes/index.ts";
import { getMeasurementStore } from "../measurements/index.ts";
import { getContractStore } from "../contracts/index.ts";
import type { ScopeAutoDeps } from "./scope-auto.ts";
import { createPrismaTemplateStore } from "./template-prisma-store.ts";
import type { AuditFn, TemplateStore } from "./template-service.ts";

const g = globalThis as unknown as { __aaTemplateStore?: TemplateStore };

export function getTemplateStore(): TemplateStore {
  return (g.__aaTemplateStore ??= createPrismaTemplateStore(getDb()));
}

/** The real stores for the template service, with audit entries recorded as this user. */
export function templateDeps(user: AuthUser) {
  const audit: AuditFn = (e) => recordAudit(user, { ...e, entityType: "scope_template" });
  return {
    store: getTemplateStore(),
    scopes: getScopeStore(),
    productIds: async () => new Set((await getScopeStore().listProducts()).map((p) => p.id)) as ReadonlySet<string>,
    familyIds: async () => new Set((await getScopeStore().listFamilies()).map((f) => f.id)) as ReadonlySet<string>,
    audit,
  };
}

/** Stores for filling and refreshing a job's scopes. Measurements are the job's Hover / typed-in records only. */
export function scopeAutoDeps(): ScopeAutoDeps {
  return { scopes: getScopeStore(), measurements: getMeasurementStore(), templates: getTemplateStore(), contracts: getContractStore() };
}
