import type { SearchStore } from "./types.ts";
import { createPrismaSearchStore } from "./prisma-store.ts";
import { getDb } from "../db.ts";

const g = globalThis as unknown as { __aaSearchStore?: SearchStore };

export function getSearchStore(): SearchStore {
  return (g.__aaSearchStore ??= createPrismaSearchStore(getDb()));
}
