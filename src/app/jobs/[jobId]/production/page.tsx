import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { hasRole } from "@/lib/auth/roles.ts";
import { getProductionStore } from "@/lib/production/index.ts";
import { ProductionError, productionView } from "@/lib/production/logic.ts";
import { STAGES } from "@/lib/rules.ts";
import { crewStrings } from "@/i18n/crew.ts";
import { PhotosPanel } from "./photos-panel.tsx";
import { WorkOrderPanel } from "./workorder-panel.tsx";
import { ProductionClient } from "./production-client.tsx";
import { StageBadge } from "@/app/stage-badge.tsx";

// Admin and the job's estimator see the whole job; a PM the trades they manage; a crew leader the trades assigned to them.
export default async function ProductionPage({ params }: { params: Promise<{ jobId: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!hasRole(user.role, ["admin", "estimator", "production_manager", "crew_leader"])) redirect("/");
  const { jobId } = await params;

  let view;
  try {
    view = await productionView(getProductionStore(), { id: user.id, role: user.role }, jobId);
  } catch (e) {
    if (e instanceof ProductionError && e.code === "not_found") notFound();
    if (e instanceof ProductionError && e.code === "forbidden") redirect(user.role === "crew_leader" ? "/schedule" : "/jobs");
    throw e;
  }

  // Only crew leaders get the Russian toggle; everyone else reads English.
  const lang = user.role === "crew_leader" ? (user.preferredLang ?? "en") : "en";
  const L = crewStrings(lang);

  return (
    <>
      <p className="noprint"><Link href={`/jobs/${view.job.id}`}>{L.production.backToJob(view.job.jobNumber)}</Link></p>
      <h1>{L.production.pageTitle(view.job.jobNumber)}</h1>
      <p className="muted">
        {view.job.propertyAddress}
        {view.job.customerName && <> · {view.job.customerName}</>}
        {" · "}<StageBadge stage={view.job.stage} />
      </p>
      {STAGES.indexOf(view.job.stage as (typeof STAGES)[number]) >= STAGES.indexOf("closeout_punchlist") && (
        <p className="noprint"><Link href={`/jobs/${view.job.id}/closeout`}>{L.production.openCloseout}</Link></p>
      )}
      <PhotosPanel jobId={view.job.id} lang={lang} />
      <WorkOrderPanel jobId={view.job.id} lang={lang} />
      <ProductionClient view={view} lang={lang} />
    </>
  );
}
