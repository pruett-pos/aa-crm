import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { getScopeStore } from "@/lib/scopes/index.ts";
import { loadScopeData } from "@/lib/scopes/load.ts";
import { getContractStore } from "@/lib/contracts/index.ts";
import { loadContractInfo } from "@/lib/contracts/load.ts";
import { getMeasurementStore } from "@/lib/measurements/index.ts";
import { defaultSquares } from "@/lib/measurements/defaults.ts";
import { hasRole } from "@/lib/auth/roles.ts";
import { en } from "@/i18n/en.ts";
import { ScopeBuilder } from "./scope-builder.tsx";
import { ContractPanel } from "./contract-panel.tsx";
import { MeasurementsPanel } from "./measurements-panel.tsx";
import { AerialPanel } from "../aerial-panel.tsx";
import { getAerialStore } from "@/lib/aerial/index.ts";
import { xactimateDeps } from "@/lib/xactimate/index.ts";
import { listForJob } from "@/lib/xactimate/service.ts";
import { XactimatePanel } from "./xactimate-panel.tsx";

export default async function ScopePage({ params }: { params: Promise<{ jobId: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!hasRole(user.role, ["admin", "estimator", "production_manager"])) redirect("/");

  const { jobId } = await params;
  const data = await loadScopeData(getScopeStore(), user, jobId);
  if (data.status === "not_found") notFound();
  if (data.status === "forbidden") redirect("/jobs");
  const latest = (await getMeasurementStore().list(jobId))[0];
  const contract = await loadContractInfo(getContractStore(), jobId);
  const aerialJob = await getAerialStore().getJob(jobId);
  // Insurance jobs: the people who build the scope can import the carrier's Xactimate estimate.
  const xactimate = data.canEdit && data.job.jobType === "insurance" ? await listForJob(xactimateDeps(), user, jobId) : null;

  return (
    <>
      <p><Link href={`/jobs/${data.job.id}`}>{en.jobOverview.backToJob(data.job.jobNumber)}</Link></p>
      <h1>{en.scope.title(data.job.jobNumber)}</h1>
      {data.canEdit && <p><Link className="button big" href={`/jobs/${data.job.id}/present`}>{en.present.openButton}</Link></p>}
      {aerialJob && <AerialPanel job={aerialJob} isAdmin={user.role === "admin"} />}
      {xactimate && <XactimatePanel jobId={data.job.id} estimates={xactimate.map((e) => ({ ...e, importedAt: e.importedAt.toISOString() }))} />}
      <MeasurementsPanel jobId={data.job.id} />
      <ScopeBuilder
        jobId={data.job.id}
        canEdit={data.canEdit}
        role={data.viewerRole}
        commissionOwnTruck={data.commissionOwnTruck}
        products={data.products}
        families={data.families}
        initial={data.scopes}
        divisions={data.divisions}
        chosen={Object.fromEntries((contract?.trades ?? []).map((t) => [t.division, t.selectedTier]))}
        defaultSquares={defaultSquares(latest?.roofAreaSqft)}
        locked={contract?.document?.status === "signed"}
        latest={latest ? {
          roofAreaSqft: latest.roofAreaSqft, facets: latest.facets, pitches: latest.pitches, ridgesHipsFt: latest.ridgesHipsFt, valleysFt: latest.valleysFt,
          rakesFt: latest.rakesFt, eavesFt: latest.eavesFt, flashingFt: latest.flashingFt, stepFlashingFt: latest.stepFlashingFt, sidingAreaSqft: latest.sidingAreaSqft,
        } : null}
      />
      {contract && <ContractPanel jobId={data.job.id} canEdit={data.canEdit} info={contract} />}
    </>
  );
}
