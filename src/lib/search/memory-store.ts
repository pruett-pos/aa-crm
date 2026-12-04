// In-memory search store for tests. It applies the same scope rules the database store does.
import type { Division } from "../rules.ts";
import { CREW_TRADE_STATUSES, PM_STAGES, rowMatches } from "./logic.ts";
import type { SearchCriteria, SearchRow, SearchScope, SearchStore } from "./types.ts";

export type MemoryJob = SearchRow & {
  estimatorId: string | null; productionManagerId: string | null;
  trades: { division: Division; status: string; crewLeaderId: string | null }[];
};

export function createMemorySearchStore(jobs: MemoryJob[], pm: Record<string, Division[]> = {}): SearchStore {
  const inScope = (j: MemoryJob, s: SearchScope): boolean => {
    switch (s.kind) {
      case "all": return true;
      case "estimator": return j.estimatorId === s.userId;
      case "pm": return PM_STAGES.includes(j.stage) && (j.productionManagerId === s.userId || j.divisions.some((d) => s.divisions.includes(d)));
      case "crew": return j.trades.some((t) => t.crewLeaderId === s.userId && (CREW_TRADE_STATUSES as readonly string[]).includes(t.status));
    }
  };
  return {
    async findJobs(scope: SearchScope, c: SearchCriteria, limit: number) {
      return jobs.filter((j) => inScope(j, scope) && rowMatches(j, c)).sort((a, b) => b.jobNumber - a.jobNumber).slice(0, limit);
    },
    async pmDivisions(userId) { return pm[userId] ?? []; },
  };
}
