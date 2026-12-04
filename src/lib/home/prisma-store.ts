import type { PrismaClient } from "../../generated/prisma/client.ts";
import type { Division } from "../rules.ts";
import { PM_STAGES } from "../search/logic.ts";
import { STALE_JOB_DAYS, INVOICE_PAST_DUE_DAYS } from "./selection.ts";
import type {
  ActivityRow, AppointmentRow, CompanyCamErrorRow, ContractDraftRow, HoverErrorRow, CrewTradeRow, DepositRow, DepreciationRow, HomeStore, InvoiceRow,
  JobRef, JobType, OpenJobRow, PmCandidateRow, PruettRun, WonRow,
} from "./types.ts";

const UUID = /^[0-9a-f-]{36}$/i;
const num = (v: bigint | number | null | undefined) => Number(v ?? 0);

/** The columns every list needs about a job, from `jobs j`, `properties p`, `customers c`. */
type RefRow = {
  job_id: string; job_number: number; stage: string; job_type: string; street: string; city: string; first_name: string; last_name: string;
};
const toRef = (r: RefRow): JobRef => ({
  jobId: r.job_id, jobNumber: r.job_number, stage: r.stage, jobType: r.job_type as JobType,
  address: `${r.street}, ${r.city}`, customerName: `${r.first_name} ${r.last_name}`.trim(),
});

const CLOSED = ["paid_in_full", "lost", "cancelled_after_approval"];
const PM_WORK_STAGES = ["materials_ordered", "scheduled", "in_production", "closeout_punchlist"];

export function createPrismaHomeStore(db: PrismaClient): HomeStore {
  return {
    async contractDrafts(): Promise<ContractDraftRow[]> {
      const rows = await db.$queryRaw<(RefRow & { draft_created_at: Date })[]>`
        SELECT j.id AS job_id, j.job_number, j.stage::text AS stage, j.job_type::text AS job_type, p.street, p.city, c.first_name, c.last_name,
               d.created_at AS draft_created_at
        FROM documents d
        JOIN jobs j ON j.id = d.job_id JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
        WHERE d.kind = 'contract' AND d.status = 'draft' AND j.stage::text <> ALL(${CLOSED})
          AND NOT EXISTS (SELECT 1 FROM documents s WHERE s.job_id = j.id AND s.kind = 'contract' AND s.status = 'signed')
        ORDER BY d.created_at LIMIT 200`;
      return rows.map((r) => ({ ...toRef(r), draftCreatedAt: r.draft_created_at }));
    },

    async depositCandidates(): Promise<DepositRow[]> {
      const rows = await db.$queryRaw<(RefRow & { contract_cents: bigint | null; has_special_order: boolean; deposit_paid: bigint; since: Date })[]>`
        SELECT j.id AS job_id, j.job_number, j.stage::text AS stage, j.job_type::text AS job_type, p.street, p.city, c.first_name, c.last_name,
               j.contract_cents, j.has_special_order,
               COALESCE((SELECT sum(pay.amount_cents) FROM payments pay WHERE pay.job_id = j.id AND pay.voided_at IS NULL AND pay.is_deposit), 0) AS deposit_paid,
               COALESCE((SELECT max(h.changed_at) FROM job_stage_history h WHERE h.job_id = j.id AND h.to_stage = 'contract_signed'), j.updated_at) AS since
        FROM jobs j JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
        WHERE j.stage = 'contract_signed'
          AND EXISTS (SELECT 1 FROM documents s WHERE s.job_id = j.id AND s.kind = 'contract' AND s.status = 'signed')
        LIMIT 500`;
      return rows.map((r) => ({
        ...toRef(r), contractCents: r.contract_cents === null ? null : num(r.contract_cents), hasSpecialOrder: r.has_special_order,
        depositPaidCents: num(r.deposit_paid), since: r.since,
      }));
    },

    async overdueInvoiceCandidates(): Promise<InvoiceRow[]> {
      const rows = await db.$queryRaw<(RefRow & { invoice_number: number; due_on: string; contract_cents: bigint | null; collected: bigint })[]>`
        SELECT j.id AS job_id, j.job_number, j.stage::text AS stage, j.job_type::text AS job_type, p.street, p.city, c.first_name, c.last_name,
               i.invoice_number, i.due_on::text AS due_on, j.contract_cents,
               COALESCE((SELECT sum(pay.amount_cents) FROM payments pay WHERE pay.job_id = j.id AND pay.voided_at IS NULL), 0) AS collected
        FROM invoices i
        JOIN jobs j ON j.id = i.job_id JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
        WHERE i.status = 'issued' AND i.voided_at IS NULL
          AND i.due_on < (now() - make_interval(days => ${INVOICE_PAST_DUE_DAYS}))::date
        ORDER BY i.due_on LIMIT 500`;
      return rows.map((r) => ({
        ...toRef(r), invoiceNumber: r.invoice_number, dueOn: r.due_on, contractCents: num(r.contract_cents), collectedCents: num(r.collected),
      }));
    },

    async depreciationJobs(): Promise<DepreciationRow[]> {
      const rows = await db.$queryRaw<(RefRow & { since: Date })[]>`
        SELECT j.id AS job_id, j.job_number, j.stage::text AS stage, j.job_type::text AS job_type, p.street, p.city, c.first_name, c.last_name,
               COALESCE((SELECT max(h.changed_at) FROM job_stage_history h WHERE h.job_id = j.id AND h.to_stage = 'depreciation_pending'), j.updated_at) AS since
        FROM jobs j JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
        WHERE j.stage = 'depreciation_pending' LIMIT 500`;
      return rows.map((r) => ({ ...toRef(r), since: r.since }));
    },

    async openJobActivity(scope): Promise<ActivityRow[]> {
      // Last activity: the latest of the job's own update, a stage change, a payment, a production event or a document.
      const pm = scope.kind === "pm";
      if (pm && !UUID.test(scope.userId)) return [];
      const divisions: string[] = pm ? scope.divisions : [];
      const userId = pm ? scope.userId : "00000000-0000-0000-0000-000000000000";
      const rows = await db.$queryRaw<(RefRow & { last_activity: Date })[]>`
        SELECT * FROM (
          SELECT j.id AS job_id, j.job_number, j.stage::text AS stage, j.job_type::text AS job_type, p.street, p.city, c.first_name, c.last_name,
                 GREATEST(
                   j.updated_at,
                   COALESCE((SELECT max(h.changed_at) FROM job_stage_history h WHERE h.job_id = j.id), j.updated_at),
                   COALESCE((SELECT max(pay.received_at) FROM payments pay WHERE pay.job_id = j.id), j.updated_at),
                   COALESCE((SELECT max(e.created_at) FROM production_events e WHERE e.job_id = j.id), j.updated_at),
                   COALESCE((SELECT max(GREATEST(d.created_at, COALESCE(d.signed_at, d.created_at))) FROM documents d WHERE d.job_id = j.id), j.updated_at)
                 ) AS last_activity
          FROM jobs j JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
          WHERE j.stage::text <> ALL(${CLOSED})
            AND (${!pm} OR (j.stage::text = ANY(${[...PM_STAGES]}) AND (j.production_manager_id = ${userId}::uuid OR j.divisions::text[] && ${divisions}::text[])))
        ) t
        WHERE t.last_activity < now() - make_interval(days => ${STALE_JOB_DAYS})
        ORDER BY t.last_activity LIMIT 500`;
      return rows.map((r) => ({ ...toRef(r), lastActivityAt: r.last_activity }));
    },

    async pmCandidates(userId, divisions: Division[]): Promise<PmCandidateRow[]> {
      if (!UUID.test(userId)) return [];
      const rows = await db.$queryRaw<(RefRow & { since: Date })[]>`
        SELECT j.id AS job_id, j.job_number, j.stage::text AS stage, j.job_type::text AS job_type, p.street, p.city, c.first_name, c.last_name,
               j.updated_at AS since
        FROM jobs j JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
        WHERE j.stage::text = ANY(${PM_WORK_STAGES})
          AND (j.production_manager_id = ${userId}::uuid OR j.divisions::text[] && ${divisions as string[]}::text[])
        ORDER BY j.updated_at LIMIT 60`;
      return rows.map((r) => ({ ...toRef(r), since: r.since }));
    },

    async reviewQueueCount() {
      return db.job.count({ where: { needsReview: true } });
    },

    async latestPruettRun(): Promise<PruettRun> {
      const r = await db.pruettSyncRun.findFirst({ orderBy: { startedAt: "desc" } });
      return r ? { status: r.status, startedAt: r.startedAt, error: r.error, warning: r.warning } : null;
    },

    async companycamErrorJobs(): Promise<CompanyCamErrorRow[]> {
      const rows = await db.$queryRaw<(RefRow & { error: string | null })[]>`
        SELECT j.id AS job_id, j.job_number, j.stage::text AS stage, j.job_type::text AS job_type, p.street, p.city, c.first_name, c.last_name,
               j.companycam_error AS error
        FROM jobs j JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
        WHERE j.companycam_status = 'error' AND j.stage::text <> ALL(${CLOSED}) ORDER BY j.job_number LIMIT 100`;
      return rows.map((r) => ({ ...toRef(r), error: r.error }));
    },

    async hoverErrorJobs(): Promise<HoverErrorRow[]> {
      const rows = await db.$queryRaw<(RefRow & { error: string | null })[]>`
        SELECT j.id AS job_id, j.job_number, j.stage::text AS stage, j.job_type::text AS job_type, p.street, p.city, c.first_name, c.last_name,
               j.hover_error AS error
        FROM jobs j JOIN properties p ON p.id = j.property_id JOIN customers c ON c.id = p.customer_id
        WHERE j.hover_status = 'error' AND j.stage::text <> ALL(${CLOSED}) ORDER BY j.job_number LIMIT 100`;
      return rows.map((r) => ({ ...toRef(r), error: r.error }));
    },

    async appointmentsNear(around, estimatorId): Promise<AppointmentRow[]> {
      const from = new Date(around.getTime() - 36 * 3_600_000), to = new Date(around.getTime() + 36 * 3_600_000);
      if (estimatorId !== null && !UUID.test(estimatorId)) return [];
      const rows = await db.job.findMany({
        where: { appointmentAt: { gte: from, lte: to }, ...(estimatorId ? { estimatorId } : {}) },
        include: { property: { include: { customer: true } } }, orderBy: { appointmentAt: "asc" }, take: 200,
      });
      const ids = [...new Set(rows.map((r) => r.estimatorId).filter((x): x is string => !!x))];
      const users = ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } }) : [];
      return rows.map((j) => ({
        jobId: j.id, jobNumber: j.jobNumber, stage: j.stage, jobType: j.jobType as JobType,
        address: `${j.property.street}, ${j.property.city}`, customerName: `${j.property.customer.firstName} ${j.property.customer.lastName}`.trim(),
        appointmentAt: j.appointmentAt!, phone: j.property.customer.phone?.trim() || null,
        estimatorName: users.find((u) => u.id === j.estimatorId)?.fullName ?? null,
      }));
    },

    async openJobsForEstimator(estimatorId): Promise<OpenJobRow[]> {
      if (!UUID.test(estimatorId)) return [];
      const rows = await db.job.findMany({
        where: { estimatorId, stage: { notIn: CLOSED as never[] } }, include: { property: { include: { customer: true } } },
        orderBy: { jobNumber: "desc" }, take: 200,
      });
      return rows.map((j) => ({
        jobId: j.id, jobNumber: j.jobNumber, stage: j.stage, jobType: j.jobType as JobType,
        address: `${j.property.street}, ${j.property.city}`, customerName: `${j.property.customer.firstName} ${j.property.customer.lastName}`.trim(),
        createdAt: j.createdAt,
      }));
    },

    async wonByEstimator(estimatorId, since): Promise<WonRow[]> {
      if (!UUID.test(estimatorId)) return [];
      const rows = await db.$queryRaw<{ job_id: string; contract_cents: bigint; won_at: Date }[]>`
        SELECT j.id AS job_id, j.contract_cents, min(h.changed_at) AS won_at
        FROM jobs j JOIN job_stage_history h ON h.job_id = j.id AND h.to_stage = 'contract_signed'
        WHERE j.estimator_id = ${estimatorId}::uuid AND j.contract_cents IS NOT NULL
        GROUP BY j.id, j.contract_cents HAVING min(h.changed_at) >= ${since}`;
      return rows.map((r) => ({ jobId: r.job_id, contractCents: num(r.contract_cents), wonAt: r.won_at }));
    },

    async monthlyGoalCents(estimatorId) {
      if (!UUID.test(estimatorId)) return null;
      const u = await db.user.findUnique({ where: { id: estimatorId }, select: { monthlyGoalCents: true } });
      return u?.monthlyGoalCents == null ? null : Number(u.monthlyGoalCents);
    },

    async crewTrades(userId): Promise<CrewTradeRow[]> {
      if (!UUID.test(userId)) return [];
      const trades = await db.productionTrade.findMany({
        where: { crewLeaderId: userId, status: { in: ["scheduled", "in_production"] } }, orderBy: { installDate: "asc" }, take: 100,
      });
      if (trades.length === 0) return [];
      const jobs = await db.job.findMany({ where: { id: { in: [...new Set(trades.map((t) => t.jobId))] } }, include: { property: true } });
      return trades.flatMap((t) => {
        const j = jobs.find((x) => x.id === t.jobId);
        if (!j) return [];
        return [{
          jobId: j.id, jobNumber: j.jobNumber, division: t.division as Division, status: t.status,
          installDate: t.installDate ? t.installDate.toISOString().slice(0, 10) : null,
          address: `${j.property.street}, ${j.property.city}, ${j.property.state} ${j.property.zip}`,
        }];
      });
    },
  };
}
