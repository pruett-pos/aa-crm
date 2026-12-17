import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { getScopeStore } from "@/lib/scopes/index.ts";
import { canReadScopes } from "@/lib/scopes/service.ts";
import { canViewPayments } from "@/lib/payments/logic.ts";
import { hasRole } from "@/lib/auth/roles.ts";
import { getWorkOrderStore } from "@/lib/workorders/index.ts";
import { jobReminders } from "@/lib/production/material-reminders.ts";
import { en } from "@/i18n/en.ts";
import { StageBadge } from "@/app/stage-badge.tsx";

// Every row goes to the job's overview page; the scope, payments, production and closeout pages are tabs there.
export default async function JobsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!hasRole(user.role, ["admin", "estimator", "production_manager", "accounting"])) redirect("/");

  const store = getScopeStore();
  const all = await store.listJobs();
  // Signed jobs whose material list is still open, for the people who pick it (admin and the job's own estimator).
  const openLists = new Map(jobReminders(await getWorkOrderStore().openMaterialLists().catch(() => []), user, new Date()).map((r) => [r.jobId, r]));
  const visible = [];
  for (const j of all) {
    const scopes = canReadScopes(user, j, await store.divisionManagerIds(j.divisions));
    const payments = canViewPayments(user, j);
    if (scopes || payments) visible.push(j);
  }

  return (
    <>
      <h1>{en.jobs.title}</h1>
      {visible.length === 0 ? (
        <p className="muted">{en.jobs.empty}</p>
      ) : (
        <ul className="job-list">
          {visible.map((j) => (
            <li key={j.id}>
              <Link href={`/jobs/${j.id}`} className="job-row">
                <strong>{en.jobs.number} {j.jobNumber}</strong>
                <StageBadge stage={j.stage} />
                <span className="muted">
                  {en.jobs.types[j.jobType]} · {j.divisions.map((d) => en.leads.divisionNames[d]).join(", ")}
                </span>
                {openLists.has(j.id) && (
                  <span className={`reminder${openLists.get(j.id)!.level === "normal" ? "" : " amber"}`}>{en.jobs.colorsNeeded(openLists.get(j.id)!.itemsLeft)}</span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
