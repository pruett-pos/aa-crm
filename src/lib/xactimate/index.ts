import { getDb } from "../db.ts";
import { getContractStore } from "../contracts/index.ts";
import { createPrismaXactimateStore } from "./prisma-store.ts";
import type { XactDeps } from "./service.ts";
import type { XactimateStore } from "./store.ts";

const g = globalThis as unknown as { __aaXactimateStore?: XactimateStore };

export function xactimateDeps(): XactDeps {
  const store = (g.__aaXactimateStore ??= createPrismaXactimateStore(getDb()));
  return { store, clearSelectionIfSelected: (jobId, division, tier) => getContractStore().clearSelectionIfSelected(jobId, division, tier) };
}
