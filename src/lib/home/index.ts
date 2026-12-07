import type { HomeStore } from "./types.ts";
import { createPrismaHomeStore } from "./prisma-store.ts";
import { getDb } from "../db.ts";

const g = globalThis as unknown as { __aaHomeStore?: HomeStore };

export function getHomeStore(): HomeStore {
  return (g.__aaHomeStore ??= createPrismaHomeStore(getDb()));
}

import { getJobOverviewStore } from "../jobs/index.ts";
import { getCommissionStore } from "../commission/index.ts";
import { loadAerialSummaries } from "../aerial/index.ts";
import { loadHome as load, type HomeView } from "./service.ts";
import type { AuthUser } from "../auth/store.ts";
import { getWorkOrderStore } from "../workorders/index.ts";
import { getCostStore } from "../costs/index.ts";

/** The home screen for the signed-in person, using the real stores. */
export function loadHomeFor(user: Pick<AuthUser, "id" | "role">, now: Date = new Date()): Promise<HomeView> {
  return load({
    home: getHomeStore(), overview: getJobOverviewStore(),
    commissionUnpaidCents: (id, through) => getCommissionStore().unpaidThrough(id, through),
    aerialSummaries: loadAerialSummaries,
    openMaterialLists: () => getWorkOrderStore().openMaterialLists(),
    receiptsToReview: () => getCostStore().reviewSummaries(),
  }, user, now);
}
