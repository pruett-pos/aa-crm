// Puts a role's home screen together: runs the (role-scoped) queries, picks what to show with the pure selectors in
// selection.ts, and adds each listed job's Next step from nextStep().
import type { AerialSummary } from "../aerial/logic.ts";
import type { AuthUser } from "../auth/store.ts";
import type { Division } from "../rules.ts";
import { localDate } from "../commission/periods.ts";
import { nextStep, type NextStep } from "../jobs/next-step.ts";
import type { JobOverviewStore } from "../jobs/types.ts";
import {
  attachNextSteps, crewDays, filterWaitingOnPm, goalProgress, listedJobIds, openJobsFor, selectNeedsAttention, soldThisMonth,
  todaysAppointments, type AttentionGroup, type CrewDay,
} from "./selection.ts";
import type { AttentionData, HomeStore, OpenJobRow } from "./types.ts";
import { homeReminders, type MaterialReminder } from "../production/material-reminders.ts";
import type { OpenMaterialList } from "../workorders/types.ts";
import { homeReceipts } from "../costs/review-reminders.ts";
import type { ReviewSummary } from "../costs/types.ts";

export type HomeDeps = {
  home: HomeStore;
  overview: JobOverviewStore;
  /** Unpaid commission total for an estimator through a company-time date. */
  commissionUnpaidCents: (estimatorId: string, throughDate: string) => Promise<number>;
  /** The aerial roof estimate summary for each of these jobs that has one (estimator "My day" only). Optional: without it no line is shown. */
  aerialSummaries?: (jobIds: string[]) => Promise<Map<string, AerialSummary>>;
  /** Signed jobs whose material list is still open (WorkOrderStore.openMaterialLists). Optional: without it no reminders. */
  openMaterialLists?: () => Promise<OpenMaterialList[]>;
  /** Supplier receipts waiting for review (CostStore.reviewSummaries). Optional: without it no receipt groups. */
  receiptsToReview?: () => Promise<ReviewSummary[]>;
};

export type Appointment = ReturnType<typeof todaysAppointments>[number] & { aerial?: AerialSummary };
export type HomeView =
  | { kind: "attention"; groups: AttentionGroup[] }
  | {
      kind: "estimator"; appointments: Appointment[];
      /** "Material lists to complete": this estimator's signed jobs still waiting on color SKUs, oldest first. */
      materialLists: MaterialReminder[];
      openJobs: { job: OpenJobRow; step: NextStep | null }[]; openTotal: number;
      soldCents: number; goalCents: number | null; goal: ReturnType<typeof goalProgress>; commissionPendingCents: number;
    }
  | { kind: "csr"; appointments: Appointment[]; reviewQueueCount: number }
  | { kind: "crew"; today: CrewDay[]; thisWeek: CrewDay[] };

export async function loadHome(deps: HomeDeps, user: Pick<AuthUser, "id" | "role">, now: Date = new Date()): Promise<HomeView> {
  const { home, overview } = deps;
  const actor = { id: user.id, role: user.role };
  // A reminder problem never breaks the home screen.
  const openLists = (): Promise<OpenMaterialList[]> => (deps.openMaterialLists ? deps.openMaterialLists().catch(() => []) : Promise.resolve([]));

  switch (user.role) {
    case "admin": case "accounting": case "production_manager": {
      const pm = user.role === "production_manager";
      const pmDivisions: Division[] = pm ? await overview.pmDivisions(user.id) : [];
      const data: AttentionData = {};
      // Each role's queries are only the ones its groups use, and a PM's are limited to their divisions in the query itself.
      if (user.role === "admin" || user.role === "accounting") {
        const [deposits, invoices, depreciation, activity] = await Promise.all([
          home.depositCandidates(), home.overdueInvoiceCandidates(), home.depreciationJobs(), home.openJobActivity({ kind: "all" }),
        ]);
        Object.assign(data, { deposits, invoices, depreciation, activity });
      }
      if (user.role === "admin") {
        const [contractDrafts, reviewQueueCount, pruett, companycamErrors, hoverErrors] = await Promise.all([
          home.contractDrafts(), home.reviewQueueCount(), home.latestPruettRun(), home.companycamErrorJobs(), home.hoverErrorJobs(),
        ]);
        Object.assign(data, { contractDrafts, reviewQueueCount, pruett, companycamErrors, hoverErrors });
      }
      if (pm) {
        const [activity, candidates] = await Promise.all([
          home.openJobActivity({ kind: "pm", userId: user.id, divisions: pmDivisions }), home.pmCandidates(user.id, pmDivisions),
        ]);
        const candidateFacts = await overview.getOverviews(candidates.map((c) => c.jobId));
        data.activity = activity;
        data.pmWaiting = filterWaitingOnPm(candidates, candidateFacts, actor, pmDivisions);
      }
      if (user.role === "admin" || pm) data.materialListsOverdue = homeReminders(await openLists(), actor, pmDivisions, now);
      if ((user.role === "admin" || pm) && deps.receiptsToReview) {
        const receipts = homeReceipts(await deps.receiptsToReview().catch(() => []), actor, pmDivisions, now);
        if (pm) data.receiptsToReview = receipts; else data.receiptsOverdue = receipts;
      }
      const groups = selectNeedsAttention({ role: user.role, userId: user.id }, data, now);
      const facts = await overview.getOverviews(listedJobIds(groups));
      return { kind: "attention", groups: attachNextSteps(groups, actor, facts, pmDivisions) };
    }

    case "estimator": {
      const today = localDate(now);
      const [appointments, open, won, goalCents, commissionPendingCents, lists] = await Promise.all([
        home.appointmentsNear(now, user.id),
        home.openJobsForEstimator(user.id),
        home.wonByEstimator(user.id, new Date(now.getTime() - 40 * 86_400_000)),
        home.monthlyGoalCents(user.id),
        deps.commissionUnpaidCents(user.id, today),
        openLists(),
      ]);
      const { jobs, total } = openJobsFor(open);
      const facts = await overview.getOverviews(jobs.map((j) => j.jobId));
      const soldCents = soldThisMonth(won, now);
      const todays = todaysAppointments(appointments, now);
      const aerial = deps.aerialSummaries ? await deps.aerialSummaries(todays.map((a) => a.jobId)).catch(() => new Map<string, AerialSummary>()) : new Map<string, AerialSummary>();
      return {
        kind: "estimator", appointments: todays.map((a) => (aerial.has(a.jobId) ? { ...a, aerial: aerial.get(a.jobId) } : a)),
        materialLists: homeReminders(lists, actor, [], now),
        openJobs: jobs.map((job) => {
          const f = facts.get(job.jobId);
          return { job, step: f ? nextStep({ stage: f.stage, user: actor, facts: f }) : null };
        }),
        openTotal: total, soldCents, goalCents, goal: goalProgress(soldCents, goalCents), commissionPendingCents,
      };
    }

    case "csr": {
      const [appointments, reviewQueueCount] = await Promise.all([home.appointmentsNear(now, null), home.reviewQueueCount()]);
      return { kind: "csr", appointments: todaysAppointments(appointments, now), reviewQueueCount };
    }

    case "crew_leader": {
      const { today, thisWeek } = crewDays(await home.crewTrades(user.id), now);
      return { kind: "crew", today, thisWeek };
    }
  }
}
