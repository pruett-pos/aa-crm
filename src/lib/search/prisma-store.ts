import type { PrismaClient } from "../../generated/prisma/client.ts";
import type { Division } from "../rules.ts";
import { CREW_TRADE_STATUSES, PM_STAGES } from "./logic.ts";
import type { SearchCriteria, SearchScope, SearchStore } from "./types.ts";

const UUID = /^[0-9a-f-]{36}$/i;
const ci = (v: string) => ({ contains: v, mode: "insensitive" as const });

export function createPrismaSearchStore(db: PrismaClient): SearchStore {
  return {
    async findJobs(scope: SearchScope, c: SearchCriteria, limit: number) {
      // Who may find the job. Mirrors canReadScopes (PM) and tradeRights.canView (crew leader).
      let scopeWhere: Record<string, unknown> = {};
      if (scope.kind === "estimator") {
        if (!UUID.test(scope.userId)) return [];
        scopeWhere = { estimatorId: scope.userId };
      } else if (scope.kind === "pm") {
        if (!UUID.test(scope.userId)) return [];
        scopeWhere = {
          stage: { in: PM_STAGES },
          OR: [{ productionManagerId: scope.userId }, ...(scope.divisions.length ? [{ divisions: { hasSome: scope.divisions } }] : [])],
        };
      } else if (scope.kind === "crew") {
        if (!UUID.test(scope.userId)) return [];
        const trades = await db.productionTrade.findMany({
          where: { crewLeaderId: scope.userId, status: { in: [...CREW_TRADE_STATUSES] } }, select: { jobId: true },
        });
        scopeWhere = { id: { in: [...new Set(trades.map((t) => t.jobId))] } };
      }

      // What was typed. Any one of these clauses may match.
      const clauses: Record<string, unknown>[] = [];
      if (c.jobNumber !== null && c.jobNumber <= 2_147_483_647) clauses.push({ jobNumber: c.jobNumber });
      if (c.phoneDigits) clauses.push({ property: { customer: { phoneDigits: { endsWith: c.phoneDigits } } } });
      if (c.tokens.length) {
        clauses.push({
          AND: c.tokens.map((t) => ({
            OR: [
              ...(c.addressOnly ? [] : [{ property: { customer: { firstName: ci(t) } } }, { property: { customer: { lastName: ci(t) } } }]),
              { property: { street: ci(t) } }, { property: { city: ci(t) } }, { property: { zip: ci(t) } },
            ],
          })),
        });
      }
      if (clauses.length === 0) return [];

      const jobs = await db.job.findMany({
        where: { AND: [scopeWhere, { OR: clauses }] },
        orderBy: { jobNumber: "desc" }, take: limit,
        include: { property: { include: { customer: true } } },
      });
      return jobs.map((j) => ({
        jobId: j.id, jobNumber: j.jobNumber, stage: j.stage as string, jobType: j.jobType as string, divisions: j.divisions as Division[],
        firstName: j.property.customer.firstName, lastName: j.property.customer.lastName,
        phone: j.property.customer.phone, phoneDigits: j.property.customer.phoneDigits,
        street: j.property.street, city: j.property.city, zip: j.property.zip,
      }));
    },
    async pmDivisions(userId) {
      if (!UUID.test(userId)) return [];
      const rows = await db.divisionManager.findMany({ where: { userId } });
      return [...new Set(rows.map((r) => r.division as Division))];
    },
  };
}
