// "What happens next on this job?" One pure function: stage + job facts + who is looking -> a label and where to go.
// Follows the SPEC section 4 lifecycle, including the insurance-only stages and depreciation. It decides nothing about
// money: the deposit rule is `depositRequiredCents` / `depositDueCents` from rules.ts, and who may act mirrors the
// rights helpers the screens already use (canWriteScopes, canRecordPayments, jobRights, tradeRights, punchRights).
import { depositDueCents, depositRequiredCents, type Division } from "../rules.ts";
import type { Role } from "../auth/roles.ts";
import { en } from "../../i18n/en.ts";
import type { JobStage } from "./stage-display.ts";

const t = en.nextStepLabels;

export type NextStepFacts = {
  id: string;
  jobType: "retail" | "insurance" | "condition_report";
  estimatorId: string | null;
  needsReview: boolean;
  /** Booked as "not sure" by the CSR: the estimator says insurance or retail first. */
  jobTypeUnconfirmed?: boolean;
  /** Combined contract total across trades; null until a package is chosen. */
  contractCents: number | null;
  hasSpecialOrder: boolean;
  /** Deposit payments recorded and not voided. */
  depositPaidCents: number;
  materialsOrdered: boolean;
  trades: { division: Division; status: string; crewLeaderId: string | null }[];
  /** Closeout punchlist: how many items exist and how many are not done yet. */
  punchTotal: number;
  punchOpen: number;
  hasLiveInvoice: boolean;
};

export type NextStep = {
  label: string;
  /** Where the button goes. Null when the person cannot do the step, or when the step is a stage change (see advanceTo). */
  href: string | null;
  /** Set when pressing the button moves the job to this stage (POST /api/jobs/[id]/advance). */
  advanceTo: JobStage | null;
  /** True when this person can do the step now; false means show who owns it instead of a button. */
  canAct: boolean;
  /** The role that normally does this step. */
  ownedBy: Role;
  /** Set when the step is answered on the page itself: pick insurance or retail (POST /api/jobs/[id]/job-type). */
  confirmJobType?: boolean;
};

export type NextStepInput = {
  stage: string;
  user: { id: string; role: Role };
  facts: NextStepFacts;
  /** Divisions this person manages, when they are a Production Manager. */
  pmDivisions?: readonly Division[];
};

/** Who may move a job through the early stages (the same people who can write its scopes). */
export function canAdvanceStage(user: { id: string; role: Role }, job: { estimatorId: string | null }): boolean {
  return user.role === "admin" || (user.role === "estimator" && job.estimatorId === user.id);
}

export function nextStep({ stage, user, facts, pmDivisions = [] }: NextStepInput): NextStep | null {
  const admin = user.role === "admin";
  const ownEstimator = user.role === "estimator" && facts.estimatorId === user.id;
  const staff = admin || ownEstimator;
  const office = admin || user.role === "accounting";
  const base = `/jobs/${facts.id}`;
  const pmOf = (d: Division) => user.role === "production_manager" && pmDivisions.includes(d);
  const crewOn = (t: { crewLeaderId: string | null; status: string }) => user.role === "crew_leader" && t.crewLeaderId === user.id;

  const link = (label: string, path: string, canAct: boolean, ownedBy: Role): NextStep =>
    ({ label, href: canAct ? `${base}${path}` : null, advanceTo: null, canAct, ownedBy });
  const advance = (label: string, to: JobStage, ownedBy: Role): NextStep =>
    ({ label, href: null, advanceTo: to, canAct: canAdvanceStage(user, facts), ownedBy });

  // A job booked as "not sure" needs its type settled before anything else: it decides the whole path (the insurance stages).
  if (facts.jobTypeUnconfirmed && (stage === "appointment_set" || stage === "inspected")) {
    return { label: t.confirmJobType, href: null, advanceTo: null, canAct: staff, ownedBy: "estimator", confirmJobType: true };
  }

  switch (stage as JobStage) {
    case "new_lead":
      // An online lead waits for a CSR to confirm the market and route it. Booking the slot has no screen yet.
      return facts.needsReview
        ? { label: t.confirmOnlineLead, href: user.role === "csr" || admin ? "/leads/review" : null, advanceTo: null, canAct: user.role === "csr" || admin, ownedBy: "csr" }
        : { label: t.bookAppointment, href: null, advanceTo: null, canAct: false, ownedBy: "csr" };

    case "appointment_set":
      return advance(t.startInspection, "inspected", "estimator");

    case "inspected":
      if (facts.jobType === "insurance") return advance(t.recordContingency, "contingency_signed", "estimator");
      if (facts.jobType === "condition_report") return null; // its own invoice-only flow is not built yet
      return link(t.buildPackages, "/scope", staff, "estimator");

    case "contingency_signed":
      return advance(t.recordClaimApproval, "claim_approved", "estimator");

    case "claim_approved":
      return link(t.buildPackages, "/scope", staff, "estimator");

    case "scope_presented":
      return link(t.getContractSigned, "/scope#contract", staff, "estimator");

    case "contract_signed": {
      // The deposit rule (over $5,000 or any special-order material) is rules.ts, not re-implemented here.
      const required = facts.contractCents === null ? 0 : depositRequiredCents(facts.contractCents, facts.hasSpecialOrder);
      if (depositDueCents(required, facts.depositPaidCents) > 0) {
        return link(t.collectDeposit, "/payments", office || ownEstimator, "estimator");
      }
      return link(t.orderMaterials, "/production", staff, "estimator");
    }

    case "deposit_collected":
      return link(t.orderMaterials, "/production", staff, "estimator");

    case "materials_ordered": {
      const unscheduled = facts.trades.length === 0 || facts.trades.some((t) => t.status === "not_scheduled");
      if (unscheduled) return link(t.proposeInstallDates, "/production", staff, "estimator");
      const canConfirm = admin || facts.trades.some((t) => t.status === "proposed" && pmOf(t.division));
      return link(t.confirmCrewAndDates, "/production", canConfirm, "production_manager");
    }

    case "scheduled": {
      const can = admin || facts.trades.some((t) => t.status === "scheduled" && (pmOf(t.division) || crewOn(t)));
      return link(t.startWork, "/production", can, "production_manager");
    }

    case "in_production": {
      const can = admin || facts.trades.some((t) => t.status === "in_production" && (pmOf(t.division) || crewOn(t)));
      return link(t.finishWork, "/production", can, "production_manager");
    }

    case "closeout_punchlist": {
      const worker = staff || facts.trades.some((t) => pmOf(t.division) || crewOn(t));
      if (facts.punchTotal === 0) return link(t.startPunchlist, "/closeout", staff || facts.trades.some((t) => pmOf(t.division)), "production_manager");
      if (facts.punchOpen > 0) return link(t.finishPunchlist, "/closeout", worker, "production_manager");
      if (!facts.hasLiveInvoice) return link(t.sendInvoice, "/closeout", office, "accounting");
      return link(t.recordPayment, "/payments", office || ownEstimator, "accounting");
    }

    case "invoiced":
      return link(t.recordPayment, "/payments", office || ownEstimator, "accounting");

    case "depreciation_pending":
      return link(t.recordDepreciation, "/payments", office || ownEstimator, "accounting");

    case "paid_in_full":
    case "lost":
    case "cancelled_after_approval":
      return null;

    default:
      return null;
  }
}
