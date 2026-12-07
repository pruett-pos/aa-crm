import { getDb } from "../db.ts";
import { recordAudit } from "../audit/index.ts";
import { createPrismaCostStore } from "./prisma-store.ts";
import type { CostStore } from "./types.ts";
import type { Audit } from "./logic.ts";

const g = globalThis as unknown as { __aaCostStore?: CostStore };

export function getCostStore(): CostStore {
  return (g.__aaCostStore ??= createPrismaCostStore(getDb()));
}

/** The audit writer the routes hand to the cost logic (null actor: the receipt agent). */
export const auditCosts: Audit = (actor, entry) => recordAudit(actor ? { id: actor.id, email: actor.email } : null, entry);
