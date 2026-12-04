import { test } from "node:test";
import assert from "node:assert/strict";
import { confirmJobType } from "../src/lib/jobs/job-type.ts";
import type { JobOverviewData } from "../src/lib/jobs/types.ts";

function store(over: Partial<JobOverviewData> = {}) {
  const job = { id: "j1", jobNumber: 12, jobType: "retail", jobTypeUnconfirmed: true, estimatorId: "est", ...over } as JobOverviewData;
  const calls: string[] = [];
  return {
    calls, job,
    getOverview: async (id: string) => (id === job.id ? job : null),
    confirmJobType: async (_id: string, t: "insurance" | "retail") => { if (!job.jobTypeUnconfirmed) return false; job.jobType = t; job.jobTypeUnconfirmed = false; calls.push(t); return true; },
  };
}
const est = { id: "est", role: "estimator" as const };

test("the job's own estimator settles insurance or retail, once", async () => {
  const s = store();
  const r = await confirmJobType(s, est, "j1", "insurance");
  assert.deepEqual([r.ok, s.job.jobType, s.job.jobTypeUnconfirmed], [true, "insurance", false]);
  const again = await confirmJobType(s, est, "j1", "retail");
  assert.deepEqual([again.ok, "error" in again && again.error, s.job.jobType], [false, "already_confirmed", "insurance"]);
});

test("admin can; another estimator, a CSR or anyone else cannot; nothing changes", async () => {
  const s = store();
  for (const u of [{ id: "other", role: "estimator" as const }, { id: "c", role: "csr" as const }, { id: "p", role: "production_manager" as const }, { id: "a", role: "accounting" as const }, { id: "x", role: "crew_leader" as const }]) {
    const r = await confirmJobType(s, u, "j1", "retail");
    assert.deepEqual([r.ok, "error" in r && r.error], [false, "forbidden"], u.role);
  }
  assert.equal(s.job.jobTypeUnconfirmed, true);
  assert.equal((await confirmJobType(s, { id: "a", role: "admin" }, "j1", "retail")).ok, true);
});

test("only insurance or retail are accepted, and the job must exist and be unsure", async () => {
  const s = store();
  for (const t of ["condition_report", "unsure", "", "RETAIL"]) assert.equal((await confirmJobType(s, est, "j1", t)).ok, false, t);
  assert.equal((await confirmJobType(s, est, "nope", "retail") as { error?: string }).error, "not_found");
  const sure = store({ jobTypeUnconfirmed: false });
  assert.equal((await confirmJobType(sure, est, "j1", "insurance") as { error?: string }).error, "already_confirmed");
  assert.equal(sure.job.jobType, "retail");
});
