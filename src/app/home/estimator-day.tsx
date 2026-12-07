import Link from "next/link";
import { en } from "@/i18n/en.ts";
import type { HomeView } from "@/lib/home/service.ts";
import { AppointmentList } from "./appointments.tsx";
import { JobLine } from "./job-line.tsx";
import { MaterialListsCard } from "../material-list-reminder.tsx";

const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

export function EstimatorDay({ view }: { view: Extract<HomeView, { kind: "estimator" }> }) {
  const t = en.home.estimator;
  const pct = view.goal ? Math.round(view.goal.pctBps / 100) : 0;
  return (
    <>
      <h1>{t.title}</h1>
      <MaterialListsCard items={view.materialLists} />
      <section className="panel">
        <h2>{t.appointments}</h2>
        <AppointmentList items={view.appointments} empty={t.appointmentsEmpty} />
      </section>
      <section className="panel">
        <h2>{t.openJobs}</h2>
        {view.openJobs.length === 0 ? (
          <p className="muted">{t.openJobsEmpty}</p>
        ) : (
          <ul className="job-list">
            {view.openJobs.map(({ job, step }) => (
              <li key={job.jobId}>
                <JobLine href={`/jobs/${job.jobId}`} title={`${en.jobs.number} ${job.jobNumber}: ${job.customerName}`} subtitle={job.address} stage={job.stage} step={step} />
              </li>
            ))}
            {view.openTotal > view.openJobs.length && <li className="muted">{t.moreJobs(view.openTotal - view.openJobs.length)}</li>}
          </ul>
        )}
      </section>
      <section className="panel results" aria-labelledby="results-h">
        <h2 id="results-h">{t.results}</h2>
        <dl>
          <div><dt>{t.sold}</dt><dd>{money(view.soldCents)}</dd></div>
          <div><dt>{t.goal}</dt><dd>{view.goalCents === null ? en.users.goalNotSet : money(view.goalCents)}</dd></div>
          <div><dt>{t.commissionPending}</dt><dd>{money(view.commissionPendingCents)}</dd></div>
        </dl>
        <p><Link className="button" href="/commissions">{en.commission.navStatement}</Link></p>
        {view.goal ? (
          <>
            <div className="goal-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t.goal}>
              <span style={{ width: `${pct}%` }} />
            </div>
            <p className="muted">{view.goal.reached ? t.goalReached : t.goalProgress(pct)}</p>
          </>
        ) : (
          <p className="muted">{t.noGoal}</p>
        )}
      </section>
    </>
  );
}
