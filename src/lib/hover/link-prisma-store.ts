import type { PrismaClient } from "../../generated/prisma/client.ts";
import type { Division } from "../rules.ts";
import type { HoverLinkJob, HoverLinkMethod, HoverLinkStatus, HoverLinkStore } from "./link-types.ts";

const UUID = /^[0-9a-f-]{36}$/i;

type Row = {
  id: string; jobNumber: number; stage: string; needsReview: boolean; divisions: string[]; estimatorId: string | null;
  hoverJobId: string | null; hoverWebUrl: string | null; hoverStatus: string; hoverLinkMethod: string | null;
  hoverAttempts: number; hoverNextAttemptAt: Date | null; hoverError: string | null; hoverAssignedTo: string | null;
  property: { street: string; city: string; state: string; zip: string; customer: { firstName: string; lastName: string; phone: string | null; email: string | null } };
};
const include = { property: { include: { customer: true } } } as const;
const isUniqueViolation = (e: unknown) => {
  const x = e as { code?: string; message?: string } | null;
  return x?.code === "P2002" || /unique constraint/i.test(x?.message ?? "");
};

export function createPrismaHoverLinkStore(db: PrismaClient): HoverLinkStore {
  const toJobs = async (rows: Row[]): Promise<HoverLinkJob[]> => {
    const ids = [...new Set(rows.map((r) => r.estimatorId).filter((x): x is string => !!x))];
    const users = ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } }) : [];
    return rows.map((r) => ({
      id: r.id, jobNumber: r.jobNumber, stage: r.stage, needsReview: r.needsReview,
      firstName: r.property.customer.firstName, lastName: r.property.customer.lastName,
      phone: r.property.customer.phone?.trim() || null, email: r.property.customer.email?.trim() || null,
      street: r.property.street, city: r.property.city, state: r.property.state, zip: r.property.zip,
      divisions: r.divisions as Division[], estimatorId: r.estimatorId, estimatorEmail: users.find((u) => u.id === r.estimatorId)?.email ?? null,
      status: r.hoverStatus as HoverLinkStatus, hoverJobId: r.hoverJobId, webUrl: r.hoverWebUrl, linkMethod: r.hoverLinkMethod as HoverLinkMethod | null,
      attempts: r.hoverAttempts, nextAttemptAt: r.hoverNextAttemptAt, error: r.hoverError, assignedTo: r.hoverAssignedTo,
    }));
  };
  const getJob = async (jobId: string): Promise<HoverLinkJob | null> => {
    if (!UUID.test(jobId)) return null;
    const r = await db.job.findUnique({ where: { id: jobId }, include });
    return r ? (await toJobs([r as Row]))[0] : null;
  };

  return {
    getJob,

    async claim(jobId, now, leaseSeconds, opts) {
      if (!UUID.test(jobId)) return null;
      const leaseEnd = new Date(now.getTime() + leaseSeconds * 1000);
      // One atomic UPDATE: of two callers at once, only one matches the WHERE and gets the job.
      const n = await db.$executeRaw`
        UPDATE jobs SET hover_status = 'pending', hover_next_attempt_at = ${leaseEnd}::timestamptz
        WHERE id = ${jobId}::uuid
          AND hover_status <> 'linked'
          AND NOT (hover_status = 'pending' AND hover_next_attempt_at > ${now}::timestamptz)
          AND (${opts.force}::boolean OR (hover_attempts < ${opts.maxAttempts}::int
               AND NOT (hover_status = 'error' AND hover_next_attempt_at > ${now}::timestamptz)))`;
      if (n === 0) return null;
      const job = await getJob(jobId);
      return job ? { ...job, status: "pending" } : null;
    },

    async setLinked(jobId, l) {
      try {
        await db.job.update({
          where: { id: jobId },
          data: { hoverStatus: "linked", hoverJobId: l.hoverJobId, hoverWebUrl: l.webUrl, hoverLinkMethod: l.method, hoverAssignedTo: l.assignedTo, hoverAttempts: 0, hoverNextAttemptAt: null, hoverError: null },
        });
        return true;
      } catch (e) {
        if (isUniqueViolation(e)) return false;
        throw e;
      }
    },

    async setError(jobId, e) {
      await db.job.update({ where: { id: jobId }, data: { hoverStatus: "error", hoverError: e.error, hoverAttempts: e.attempts, hoverNextAttemptAt: e.nextAttemptAt } });
    },

    async hoverJobOwner(hoverJobId) {
      const r = await db.job.findUnique({ where: { hoverJobId }, select: { id: true } });
      return r?.id ?? null;
    },

    async listNeedingSync(limit, now, maxAttempts) {
      const rows = await db.job.findMany({
        where: {
          hoverStatus: { not: "linked" }, needsReview: false, divisions: { has: "roofing" },
          stage: { notIn: ["lost", "cancelled_after_approval"] }, hoverAttempts: { lt: maxAttempts },
          // Only jobs that already tried (or were booked with an appointment): a plain new lead never gets a Hover job.
          appointmentAt: { not: null },
          OR: [{ hoverNextAttemptAt: null }, { hoverNextAttemptAt: { lte: now } }],
        },
        orderBy: { jobNumber: "asc" }, take: limit, include,
      });
      return toJobs(rows as Row[]);
    },
  };
}
