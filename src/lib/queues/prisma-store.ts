import type { PrismaClient } from "../../generated/prisma/client.ts";
import type { JobRef, JobType } from "../home/types.ts";
import type { CompanyCamFailRow, HoverFailRow, DepreciationQueueRow, OwedRow, PruettFail, QueueStore, QuickBooksEvent, ReadyRow } from "./types.ts";

const UUID = /^[0-9a-f-]{36}$/i;
const num = (v: bigint | number | null | undefined) => Number(v ?? 0);
type RefRow = { job_id: string; job_number: number; stage: string; job_type: string; street: string; city: string; first_name: string; last_name: string };
const toRef = (r: RefRow): JobRef => ({
  jobId: r.job_id, jobNumber: r.job_number, stage: r.stage, jobType: r.job_type as JobType,
  address: `${r.street}, ${r.city}`, customerName: `${r.first_name} ${r.last_name}`.trim(),
});
const CLOSED = ["paid_in_full", "lost", "cancelled_after_approval"];

export function createPrismaQueueStore(db: PrismaClient): QueueStore {
  return {
    async readyCandidates(): Promise<ReadyRow[]> {
      const rows = await db.$queryRaw<(RefRow & {
        signed: boolean; total: bigint; done: bigint; live_invoice: boolean; completed_at: Date | null; completed_by: string | null; since: Date;
      })[]>`
        SELECT j.id AS job_id, j.job_number, j.stage::text AS stage, j.job_type::text AS job_type, p.street, p.city, c.first_name, c.last_name,
               EXISTS (SELECT 1 FROM documents s WHERE s.job_id = j.id AND s.kind = 'contract' AND s.status = 'signed') AS signed,
               (SELECT count(*) FROM punchlist_items i WHERE i.job_id = j.id) AS total,
               (SELECT count(*) FROM punchlist_items i WHERE i.job_id = j.id AND i.done) AS done,
               EXISTS (SELECT 1 FROM invoices v WHERE v.job_id = j.id AND v.voided_at IS NULL) AS live_invoice,
               j.punchlist_completed_at AS completed_at, u.full_name AS completed_by,
               COALESCE((SELECT max(h.changed_at) FROM job_stage_history h WHERE h.job_id = j.id AND h.to_stage = 'closeout_punchlist'), j.updated_at) AS since
        FROM jobs j JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
        LEFT JOIN users u ON u.id = j.punchlist_completed_by
        WHERE j.stage = 'closeout_punchlist' LIMIT 500`;
      return rows.map((r) => ({
        ...toRef(r), contractSigned: r.signed, itemsTotal: num(r.total), itemsDone: num(r.done), hasLiveInvoice: r.live_invoice,
        completedAt: r.completed_at, completedByName: r.completed_by, since: r.since,
      }));
    },

    async invoicedWithBalance(): Promise<OwedRow[]> {
      const rows = await db.$queryRaw<(RefRow & { invoice_number: number; due_on: string; contract_cents: bigint | null; collected: bigint })[]>`
        SELECT j.id AS job_id, j.job_number, j.stage::text AS stage, j.job_type::text AS job_type, p.street, p.city, c.first_name, c.last_name,
               i.invoice_number, i.due_on::text AS due_on, j.contract_cents,
               COALESCE((SELECT sum(pay.amount_cents) FROM payments pay WHERE pay.job_id = j.id AND pay.voided_at IS NULL), 0) AS collected
        FROM invoices i
        JOIN jobs j ON j.id = i.job_id JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
        WHERE i.status = 'issued' AND i.voided_at IS NULL AND j.stage::text <> ALL(${CLOSED})
        ORDER BY i.due_on LIMIT 1000`;
      return rows.map((r) => ({ ...toRef(r), invoiceNumber: r.invoice_number, dueOn: r.due_on, contractCents: num(r.contract_cents), collectedCents: num(r.collected) }));
    },

    async depreciationQueue(): Promise<DepreciationQueueRow[]> {
      const rows = await db.$queryRaw<(RefRow & { since: Date; f_at: Date | null; f_by: string | null; f_note: string | null })[]>`
        SELECT j.id AS job_id, j.job_number, j.stage::text AS stage, j.job_type::text AS job_type, p.street, p.city, c.first_name, c.last_name,
               COALESCE((SELECT max(h.changed_at) FROM job_stage_history h WHERE h.job_id = j.id AND h.to_stage = 'depreciation_pending'), j.updated_at) AS since,
               f.created_at AS f_at, fu.full_name AS f_by, f.note AS f_note
        FROM jobs j JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
        LEFT JOIN LATERAL (SELECT * FROM depreciation_followups d WHERE d.job_id = j.id ORDER BY d.created_at DESC LIMIT 1) f ON true
        LEFT JOIN users fu ON fu.id = f.created_by
        WHERE j.stage = 'depreciation_pending' LIMIT 1000`;
      return rows.map((r) => ({ ...toRef(r), since: r.since, lastFollowUp: r.f_at && r.f_note !== null ? { at: r.f_at, byName: r.f_by, note: r.f_note } : null }));
    },

    async companycamFailures(): Promise<CompanyCamFailRow[]> {
      const rows = await db.$queryRaw<(RefRow & { error: string | null })[]>`
        SELECT j.id AS job_id, j.job_number, j.stage::text AS stage, j.job_type::text AS job_type, p.street, p.city, c.first_name, c.last_name,
               j.companycam_error AS error
        FROM jobs j JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
        WHERE j.companycam_status = 'error' AND j.stage::text <> ALL(${CLOSED}) ORDER BY j.job_number LIMIT 200`;
      return rows.map((r) => ({ ...toRef(r), error: r.error }));
    },

    async hoverFailures(): Promise<HoverFailRow[]> {
      const rows = await db.$queryRaw<(RefRow & { error: string | null })[]>`
        SELECT j.id AS job_id, j.job_number, j.stage::text AS stage, j.job_type::text AS job_type, p.street, p.city, c.first_name, c.last_name,
               j.hover_error AS error
        FROM jobs j JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
        WHERE j.hover_status = 'error' AND j.stage::text <> ALL(${CLOSED}) ORDER BY j.job_number LIMIT 200`;
      return rows.map((r) => ({ ...toRef(r), error: r.error }));
    },

    async latestPruettFailure(): Promise<PruettFail> {
      const r = await db.pruettSyncRun.findFirst({ orderBy: { startedAt: "desc" } });
      return r && r.status === "error" ? { startedAt: r.startedAt, error: r.error } : null;
    },

    async quickbooksErrors(): Promise<QuickBooksEvent[]> {
      const rows = await db.integrationEvent.findMany({ where: { system: "quickbooks", status: "error" }, orderBy: { createdAt: "desc" }, take: 200 });
      return rows.map((r) => ({ id: String(r.id), at: r.createdAt, error: r.error }));
    },

    async jobStage(jobId) {
      if (!UUID.test(jobId)) return null;
      const j = await db.job.findUnique({ where: { id: jobId }, select: { stage: true } });
      return j ? j.stage : null;
    },

    async addFollowUp(jobId, note, userId) {
      await db.depreciationFollowup.create({ data: { jobId, note, createdBy: userId } });
    },
  };
}
