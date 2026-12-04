import type { QueueStore } from "./types.ts";
import { createPrismaQueueStore } from "./prisma-store.ts";
import { getDb } from "../db.ts";
import { getJobOverviewStore } from "../jobs/index.ts";
import { loadQueues as load } from "./service.ts";
import type { Queue } from "./selection.ts";
import type { AuthUser } from "../auth/store.ts";

const g = globalThis as unknown as { __aaQueueStore?: QueueStore };
export function getQueueStore(): QueueStore {
  return (g.__aaQueueStore ??= createPrismaQueueStore(getDb()));
}
export function loadQueuesFor(user: Pick<AuthUser, "id" | "role">, page = 0, now: Date = new Date()): Promise<Queue[]> {
  return load({ queues: getQueueStore(), overview: getJobOverviewStore() }, user, page, now);
}
