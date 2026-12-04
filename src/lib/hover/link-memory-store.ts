import type { HoverLinkJob, HoverLinkMethod, HoverLinkStore } from "./link-types.ts";

/** In-memory store for tests. Not used by the app. */
export class MemoryHoverLinkStore implements HoverLinkStore {
  jobs: HoverLinkJob[] = [];

  add(over: Partial<HoverLinkJob> = {}): HoverLinkJob {
    const n = this.jobs.length + 1;
    const job: HoverLinkJob = {
      id: `j${n}`, jobNumber: n, stage: "appointment_set", needsReview: false, firstName: "Dana", lastName: "Miller", phone: "417-555-0100", email: "dana@example.com",
      street: "100 Example Rd", city: "West Plains", state: "MO", zip: "65775", divisions: ["roofing"], estimatorId: "est1", estimatorEmail: "est1@example.com",
      status: "none", hoverJobId: null, webUrl: null, linkMethod: null, assignedTo: null, attempts: 0, nextAttemptAt: null, error: null, ...over,
    };
    this.jobs.push(job);
    return job;
  }

  async getJob(jobId: string) { const j = this.jobs.find((x) => x.id === jobId); return j ? { ...j } : null; }

  async claim(jobId: string, now: Date, leaseSeconds: number, opts: { force: boolean; maxAttempts: number }) {
    const j = this.jobs.find((x) => x.id === jobId);
    if (!j || j.status === "linked") return null;
    if (j.status === "pending" && j.nextAttemptAt !== null && j.nextAttemptAt > now) return null;
    if (!opts.force) {
      if (j.attempts >= opts.maxAttempts) return null;
      if (j.status === "error" && j.nextAttemptAt !== null && j.nextAttemptAt > now) return null;
    }
    j.status = "pending";
    j.nextAttemptAt = new Date(now.getTime() + leaseSeconds * 1000);
    return { ...j };
  }

  async setLinked(jobId: string, l: { hoverJobId: string; webUrl: string | null; method: HoverLinkMethod; assignedTo: string | null }) {
    if (this.jobs.some((j) => j.id !== jobId && j.hoverJobId === l.hoverJobId)) return false;
    const j = this.jobs.find((x) => x.id === jobId)!;
    Object.assign(j, { status: "linked", hoverJobId: l.hoverJobId, webUrl: l.webUrl, linkMethod: l.method, assignedTo: l.assignedTo, attempts: 0, nextAttemptAt: null, error: null });
    return true;
  }
  async setError(jobId: string, e: { error: string; attempts: number; nextAttemptAt: Date }) {
    const j = this.jobs.find((x) => x.id === jobId)!;
    Object.assign(j, { status: "error", error: e.error, attempts: e.attempts, nextAttemptAt: e.nextAttemptAt });
  }
  async hoverJobOwner(hoverJobId: string) { return this.jobs.find((j) => j.hoverJobId === hoverJobId)?.id ?? null; }
  async listNeedingSync(limit: number, now: Date, maxAttempts: number) {
    return this.jobs
      .filter((j) => j.status !== "linked" && !j.needsReview && j.stage !== "lost" && j.stage !== "cancelled_after_approval"
        && j.divisions.includes("roofing") && j.attempts < maxAttempts && (j.nextAttemptAt === null || j.nextAttemptAt <= now))
      .slice(0, limit).map((j) => ({ ...j }));
  }
}
