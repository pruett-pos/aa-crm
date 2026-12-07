// In-memory AgentStore for tests.
import type { Division } from "../rules.ts";
import type { AgentStore, EmailOutcome, RunCounts, RunRow } from "./agent.ts";
import type { JobCandidate } from "./match.ts";

export class MemoryAgentStore implements AgentStore {
  emails = new Map<string, { outcome: EmailOutcome; attempts: number; labelApplied: string | null; receiptId: string | null; error: string | null }>();
  jobs: JobCandidate[] = [];
  /** jobId -> SKU -> trades */
  skus = new Map<string, Map<string, Division[]>>();
  runs: RunRow[] = [];
  async emailSeen(id: string) { const e = this.emails.get(id); return e ? { outcome: e.outcome, attempts: e.attempts, labelApplied: e.labelApplied } : null; }
  async recordEmail(e: Parameters<AgentStore["recordEmail"]>[0]) {
    const was = this.emails.get(e.messageId);
    this.emails.set(e.messageId, { outcome: e.outcome, attempts: (was?.attempts ?? 0) + 1, labelApplied: was?.labelApplied ?? null, receiptId: e.receiptId ?? null, error: e.error ?? null });
  }
  async setEmailLabel(id: string, label: string) { const e = this.emails.get(id); if (e) e.labelApplied = label; }
  async candidates() { return this.jobs.map((j) => ({ ...j })); }
  async skuDivisions(jobId: string, skus: string[]) {
    const m = this.skus.get(jobId) ?? new Map();
    return new Map(skus.filter((s) => m.has(s)).map((s) => [s, m.get(s)!]));
  }
  async startRun(trigger: "cron" | "manual", _userId: string | null, now: Date) {
    if (this.runs.some((r) => r.status === "running")) return null;
    const id = `run${this.runs.length + 1}`;
    this.runs.push({ id, trigger, status: "running", startedAt: now, finishedAt: null, error: null, messages: 0, applied: 0, needsReview: 0, notReceipts: 0, duplicates: 0, errors: 0 });
    return id;
  }
  async finishRun(id: string, status: "ok" | "warning" | "error", c: RunCounts, error: string | null, now: Date) {
    const r = this.runs.find((x) => x.id === id);
    if (r) Object.assign(r, c, { status, error, finishedAt: now });
  }
  async latestRun() { return this.runs.at(-1) ?? null; }
}
