import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { getJobOverviewStore } from "@/lib/jobs/index.ts";
import { getScopeStore } from "@/lib/scopes/index.ts";
import { canWriteScopes } from "@/lib/scopes/service.ts";
import { jobAccess } from "@/lib/jobs/access.ts";
import { nextStep } from "@/lib/jobs/next-step.ts";
import { balanceDueCents } from "@/lib/rules.ts";
import { en } from "@/i18n/en.ts";
import { StageBadge } from "@/app/stage-badge.tsx";
import { TakePhoto } from "./production/take-photo.tsx";
import { CrewCard } from "./crew-card.tsx";
import { crewStrings } from "@/i18n/crew.ts";
import { loadCrewCard } from "@/lib/crew/card.ts";
import { getProductionStore } from "@/lib/production/index.ts";
import { ProductionError } from "@/lib/production/logic.ts";
import { getWorkOrderStore } from "@/lib/workorders/index.ts";
import { getAerialStore } from "@/lib/aerial/index.ts";
import { AerialPanel } from "./aerial-panel.tsx";
import { canPlacePin } from "@/lib/aerial/logic.ts";
import { getHoverLinkStore } from "@/lib/hover/index.ts";
import { getCompanyCamStore } from "@/lib/companycam/index.ts";
import { canManageProject } from "@/lib/companycam/logic.ts";
import { companyCamLinks, hoverLinks } from "@/lib/links/open.ts";
import { OpenLinksButtons } from "./open-links.tsx";
import { AdvanceButton } from "./advance-button.tsx";
import { JobTypeButtons } from "./job-type-buttons.tsx";
import { jobReminders } from "@/lib/production/material-reminders.ts";
import { MaterialListBanner } from "@/app/material-list-reminder.tsx";

const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

// The hub for one job. Who sees what comes from jobAccess (built from the same rights as the pages it links to):
// crew leaders see the address and their trades only; money shows for admin, accounting and the job's own estimator.
export default async function JobOverviewPage({ params }: { params: Promise<{ jobId: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { jobId } = await params;

  // Crew leaders get their own phone-first card, in their language (no prices, no customer phone).
  if (user.role === "crew_leader") {
    try {
      const card = await loadCrewCard(getProductionStore(), getWorkOrderStore(), { id: user.id, role: user.role }, jobId);
      return <CrewCard card={card} t={crewStrings(user.preferredLang)} />;
    } catch (e) {
      if (e instanceof ProductionError && (e.code === "not_found" || e.code === "forbidden")) notFound();
      throw e;
    }
  }

  const store = getJobOverviewStore();
  const job = await store.getOverview(jobId);
  if (!job) notFound();
  const pmDivisions = user.role === "production_manager" ? await store.pmDivisions(user.id) : [];
  const managerIds = await getScopeStore().divisionManagerIds(job.divisions);
  const access = jobAccess(user, job, managerIds, pmDivisions);
  if (!access.canView) notFound(); // told it doesn't exist, as on the other job screens

  const mine = job.trades;
  const aerialJob = await getAerialStore().getJob(jobId);
  // "Open in Hover" / "Open in CompanyCam" for admin and the job's own estimator.
  const canOpenLinks = canManageProject({ id: user.id, role: user.role }, { estimatorId: job.estimatorId });
  const [hoverJob, ccJob] = canOpenLinks ? await Promise.all([getHoverLinkStore().getJob(jobId), getCompanyCamStore().getJob(jobId)]) : [null, null];
  const next = nextStep({ stage: job.stage, user: { id: user.id, role: user.role }, facts: job, pmDivisions });
  const fullAddress = `${job.address.street}, ${job.address.city}, ${job.address.state} ${job.address.zip}`;
  const mapsUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(fullAddress)}`;
  const telUrl = job.customer.phone ? `tel:${job.customer.phone.replace(/[^\d+]/g, "")}` : null;
  const contract = job.contractCents;
  // "Material list needed - N items" for admin and the job's own estimator (jobReminders decides who), never an email.
  const listReminder = ["admin", "estimator"].includes(user.role)
    ? jobReminders((await getWorkOrderStore().openMaterialLists().catch(() => [])).filter((r) => r.jobId === job.id), user, new Date())[0]
    : undefined;
  const canPresent = canWriteScopes(user, { id: job.id, stage: job.stage as never, divisions: job.divisions, estimatorId: job.estimatorId, productionManagerId: job.productionManagerId });

  return (
    <>
      <p className="noprint"><Link href={user.role === "csr" ? "/leads" : "/jobs"}>{user.role === "csr" ? en.leads.navList : en.jobOverview.backToJobs}</Link></p>
      <h1>{en.jobOverview.title(job.jobNumber)}</h1>
      <MaterialListBanner reminder={listReminder} />

      {next ? (
        <section className="next-step" aria-label={en.jobOverview.nextStep}>
          <p className="next-step-kicker">{next.canAct ? en.jobOverview.nextStep : en.jobOverview.nextUp}</p>
          {next.canAct && next.confirmJobType ? (
            <JobTypeButtons jobId={job.id} />
          ) : next.canAct && next.advanceTo ? (
            <AdvanceButton jobId={job.id} to={next.advanceTo} label={next.label} />
          ) : next.canAct && next.href ? (
            <Link href={next.href} className="next-step-btn">{next.label}</Link>
          ) : (
            <>
              <p className="next-step-label">{next.label}</p>
              <p className="muted">{en.jobOverview.waitingOn(en.roles[next.ownedBy])}</p>
            </>
          )}
        </section>
      ) : (
        <p className="muted next-step-none">{["lost", "cancelled_after_approval"].includes(job.stage) ? en.jobOverview.closedJob : en.jobOverview.nothingNext}</p>
      )}

      {canPresent && (
        <p className="noprint"><Link className="button big" href={`/jobs/${job.id}/present`}>{en.present.openButton}</Link></p>
      )}

      {canOpenLinks && (
        <OpenLinksButtons
          jobId={job.id}
          hover={{ links: hoverJob?.status === "linked" && hoverJob.hoverJobId ? hoverLinks(hoverJob.hoverJobId, hoverJob.webUrl) : null, failed: hoverJob?.status === "error", assignedTo: hoverJob?.status === "linked" ? hoverJob.assignedTo : null }}
          companycam={{ links: ccJob?.status === "linked" && ccJob.projectId ? companyCamLinks(ccJob.projectId, ccJob.projectUrl) : null, failed: ccJob?.status === "error" }}
        />
      )}

      {["admin", "estimator", "production_manager"].includes(user.role) && <TakePhoto jobId={job.id} />}

      {access.tabs.length > 0 && (
        <nav className="job-tabs noprint" aria-label={en.jobOverview.tabsLabel}>
          {access.tabs.map((t) => <Link key={t.key} href={t.path} className="job-tab">{en.jobOverview.tabs[t.key]}</Link>)}
        </nav>
      )}

      <div className="panel">
        <dl>
          {access.canSeeCustomer && (
            <div><dt>{en.jobOverview.customer}</dt><dd>{job.customer.name}</dd></div>
          )}
          {access.canSeeCustomer && telUrl && (
            <div><dt>{en.jobOverview.call}</dt><dd><a className="tap" href={telUrl}>{job.customer.phone}</a></dd></div>
          )}
          <div><dt>{en.jobOverview.address}</dt><dd><a className="tap" href={mapsUrl} target="_blank" rel="noopener noreferrer">{fullAddress}</a></dd></div>
          <div><dt>{en.jobOverview.stage}</dt><dd><StageBadge stage={job.stage} /></dd></div>
          <div><dt>{en.jobOverview.divisions}</dt><dd>{job.divisions.map((d) => en.leads.divisionNames[d]).join(", ")}</dd></div>
          <div><dt>{en.jobOverview.jobType}</dt><dd>{en.jobs.types[job.jobType]}</dd></div>
          <div><dt>{en.jobOverview.estimator}</dt><dd>{job.estimatorName ?? en.jobOverview.unassigned}</dd></div>
        </dl>
      </div>

      {aerialJob && <AerialPanel job={aerialJob} isAdmin={user.role === "admin"} canPin={canPlacePin(user, aerialJob)} />}

      {access.canSeeMoney && (
        <div className="panel">
          <dl>
            <div><dt>{en.jobOverview.contractTotal}</dt><dd>{contract === null ? <span className="muted">{en.jobOverview.noContractYet}</span> : money(contract)}</dd></div>
            <div><dt>{en.jobOverview.collected}</dt><dd>{money(job.collectedCents)}</dd></div>
            {contract !== null && <div><dt>{en.jobOverview.balance}</dt><dd>{money(balanceDueCents(contract, job.collectedCents))}</dd></div>}
          </dl>
        </div>
      )}

      {mine.length > 0 && (
        <div className="panel">
          <h2>{en.jobOverview.installSchedule}</h2>
          <dl>
            {mine.map((t) => (
              <div key={t.division}>
                <dt>{en.leads.divisionNames[t.division]}</dt>
                <dd>{en.jobOverview.tradeStatus[t.status as keyof typeof en.jobOverview.tradeStatus] ?? ""}{t.installDate ? ` · ${en.jobOverview.installOn} ${t.installDate}` : ""}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </>
  );
}
