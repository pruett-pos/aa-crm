// Who may open a job's overview and what is on it. Composed from the rights helpers each screen already uses, so the
// hub never shows a tab or a number its target page would refuse.
import { can } from "../auth/roles.ts";
import type { AuthUser } from "../auth/store.ts";
import { canReadScopes, canWriteScopes } from "../scopes/service.ts";
import { canViewPayments } from "../payments/logic.ts";
import { jobRights, tradeRights } from "../production/rights.ts";
import { punchRights } from "../closeout/rights.ts";
import { costRights } from "../costs/rights.ts";
import { STAGES, type Division, type Stage } from "../rules.ts";
import type { Actor, ProductionJob, TradeRow } from "../production/types.ts";
import type { JobOverviewData } from "./types.ts";

export type TabKey = "scope" | "contract" | "production" | "payments" | "closeout" | "costs";
export type JobAccess = {
  canView: boolean;
  canSeeCustomer: boolean;
  canSeeMoney: boolean;
  canWrite: boolean;
  tabs: { key: TabKey; path: string }[];
};

const reached = (stage: string, at: Stage) => STAGES.indexOf(stage as Stage) >= STAGES.indexOf(at);

export function jobAccess(
  user: Pick<AuthUser, "id" | "role">, job: JobOverviewData, managerIds: string[], pmDivisions: readonly Division[],
): JobAccess {
  const actor: Actor = { id: user.id, role: user.role };
  const scopeJob = { id: job.id, stage: job.stage as Stage, divisions: job.divisions, estimatorId: job.estimatorId, productionManagerId: job.productionManagerId };
  const scopes = canReadScopes(user as AuthUser, scopeJob, managerIds);
  const money = canViewPayments(user as AuthUser, job);

  const prodJob: ProductionJob = {
    id: job.id, jobNumber: job.jobNumber, stage: job.stage as ProductionJob["stage"], estimatorId: job.estimatorId, divisions: job.divisions,
    customerName: job.customer.name, propertyAddress: "", contractSigned: job.contractSigned,
    depositRequiredCents: job.depositRequiredCents, depositPaidCents: job.depositPaidCents,
    materialsOrderedAt: job.materialsOrdered ? new Date(0) : null, poReference: job.poReference,
  };
  const tradeRows = job.trades.map((t) => ({ division: t.division, status: t.status, crewLeaderId: t.crewLeaderId }) as Pick<TradeRow, "division" | "status" | "crewLeaderId">);
  const production = jobRights(actor, prodJob, pmDivisions).canViewAll || tradeRows.some((t) => tradeRights(actor, prodJob, t, pmDivisions).canView);
  const punch = punchRights(actor, job, job.trades.map((t) => ({ division: t.division, status: t.status as never, crewLeaderId: t.crewLeaderId })), pmDivisions).canView;

  const canView = scopes || money || production || punch || can(user.role, "viewAllJobs");
  const tabs: JobAccess["tabs"] = [];
  const base = `/jobs/${job.id}`;
  if (scopes) tabs.push({ key: "scope", path: `${base}/scope` });
  if (scopes && reached(job.stage, "scope_presented")) tabs.push({ key: "contract", path: `${base}/scope#contract` });
  if (production && reached(job.stage, "contract_signed")) tabs.push({ key: "production", path: `${base}/production` });
  if (money && reached(job.stage, "contract_signed")) tabs.push({ key: "payments", path: `${base}/payments` });
  if ((scopes || money || punch) && reached(job.stage, "closeout_punchlist") && (money || punch)) tabs.push({ key: "closeout", path: `${base}/closeout` });
  if (costRights(user, job, pmDivisions).canView && reached(job.stage, "contract_signed")) tabs.push({ key: "costs", path: `${base}/costs` });
  return {
    canView,
    // Crew leaders get the address and their trades, never the customer's name or phone (SPEC slice 8).
    canSeeCustomer: canView && user.role !== "crew_leader",
    canSeeMoney: money,
    canWrite: canWriteScopes(user as AuthUser, scopeJob),
    tabs,
  };
}
