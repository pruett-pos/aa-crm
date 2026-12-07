// Postgres AgentStore: receipt_emails, receipt_agent_runs, and the job data matching needs.
import type { PrismaClient } from "../../generated/prisma/client.ts";
import type { Division } from "../rules.ts";
import type { AgentStore, EmailOutcome, RunRow } from "./agent.ts";
import type { JobCandidate } from "./match.ts";

const UUID = /^[0-9a-f-]{36}$/i;
const STALE_RUN_MS = 30 * 60 * 1000;
const RUN_LOCK = 7305033;

type RunRecord = Awaited<ReturnType<PrismaClient["receiptAgentRun"]["findFirstOrThrow"]>>;
const toRun = (r: RunRecord): RunRow => ({
  id: r.id, trigger: r.trigger as RunRow["trigger"], status: r.status, startedAt: r.startedAt, finishedAt: r.finishedAt, error: r.error,
  messages: r.messages, applied: r.applied, needsReview: r.needsReview, notReceipts: r.notReceipts, duplicates: r.duplicates, errors: r.errors,
});

export function createPrismaAgentStore(db: PrismaClient): AgentStore {
  return {
    async emailSeen(messageId) {
      const r = await db.receiptEmail.findUnique({ where: { messageId } });
      return r ? { outcome: r.outcome as EmailOutcome, attempts: r.attempts, labelApplied: r.labelApplied } : null;
    },
    async recordEmail(e) {
      const data = { receivedAt: e.receivedAt, fromAddress: e.from.slice(0, 300), subject: e.subject.slice(0, 300), outcome: e.outcome, receiptId: e.receiptId ?? null, error: e.error ?? null };
      await db.receiptEmail.upsert({
        where: { messageId: e.messageId },
        create: { messageId: e.messageId, ...data, attempts: 1 },
        update: { ...data, attempts: { increment: 1 }, updatedAt: new Date() },
      });
    },
    async setEmailLabel(messageId, label) {
      await db.receiptEmail.update({ where: { messageId }, data: { labelApplied: label, updatedAt: new Date() } });
    },
    async candidates(): Promise<JobCandidate[]> {
      const rows = await db.$queryRaw<{ id: string; job_number: number; stage: string; divisions: string[]; po_reference: string | null; street: string; city: string; zip: string; first_name: string; last_name: string }[]>`
        SELECT j.id, j.job_number, j.stage::text AS stage, j.divisions::text[] AS divisions, j.po_reference, p.street, p.city, p.zip, c.first_name, c.last_name
        FROM jobs j JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
        WHERE j.stage NOT IN ('lost', 'cancelled_after_approval')`;
      return rows.map((r) => ({
        jobId: r.id, jobNumber: r.job_number, stage: r.stage, divisions: r.divisions as Division[], poReference: r.po_reference,
        street: r.street, city: r.city, zip: r.zip, lastName: r.last_name, customerName: `${r.first_name} ${r.last_name}`.trim(),
      }));
    },
    async skuDivisions(jobId, skus) {
      const out = new Map<string, Division[]>();
      if (!UUID.test(jobId) || skus.length === 0) return out;
      const rows = await db.$queryRaw<{ sku: string; division: string }[]>`
        SELECT DISTINCT upper(p.pruett_sku) AS sku, s.division::text AS division
        FROM scopes s JOIN scope_items i ON i.scope_id = s.id
        JOIN products p ON p.id = i.product_id OR p.id = i.picked_product_id
        WHERE s.job_id = ${jobId}::uuid AND s.selected AND upper(p.pruett_sku) = ANY(${skus.map((s) => s.toUpperCase())}::text[])`;
      for (const r of rows) out.set(r.sku, [...(out.get(r.sku) ?? []), r.division as Division]);
      return out;
    },
    async startRun(trigger, userId, now) {
      return db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${RUN_LOCK})`;   // cron and "Check now" take turns
        await tx.receiptAgentRun.updateMany({
          where: { status: "running", startedAt: { lt: new Date(now.getTime() - STALE_RUN_MS) } },
          data: { status: "error", finishedAt: now, error: "The run never finished" },
        });
        if ((await tx.receiptAgentRun.count({ where: { status: "running" } })) > 0) return null;
        return (await tx.receiptAgentRun.create({ data: { trigger, triggeredBy: userId && UUID.test(userId) ? userId : null, startedAt: now } })).id;
      });
    },
    async finishRun(id, status, c, error, now) {
      await db.receiptAgentRun.update({ where: { id }, data: { status, finishedAt: now, error, ...c } });
    },
    async latestRun() {
      const r = await db.receiptAgentRun.findFirst({ orderBy: { startedAt: "desc" } });
      return r ? toRun(r) : null;
    },
  };
}
