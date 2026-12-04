import type { JobOverviewStore } from "./types.ts";
import { createPrismaJobOverviewStore } from "./prisma-store.ts";
import { getDb } from "../db.ts";

const g = globalThis as unknown as { __aaJobOverviewStore?: JobOverviewStore };

export function getJobOverviewStore(): JobOverviewStore {
  return (g.__aaJobOverviewStore ??= createPrismaJobOverviewStore(getDb()));
}
