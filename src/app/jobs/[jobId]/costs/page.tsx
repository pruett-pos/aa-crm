import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { hasRole } from "@/lib/auth/roles.ts";
import { getCostStore } from "@/lib/costs/index.ts";
import { CostError, costView } from "@/lib/costs/logic.ts";
import { en } from "@/i18n/en.ts";
import { CostsClient } from "./costs-client.tsx";

// Admin, accounting and the job's Production Manager see everything; the job's own estimator sees totals only.
export default async function CostsPage({ params }: { params: Promise<{ jobId: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!hasRole(user.role, ["admin", "accounting", "production_manager", "estimator"])) redirect("/");
  const { jobId } = await params;
  let view;
  try {
    view = await costView(getCostStore(), user, jobId);
  } catch (e) {
    if (e instanceof CostError && e.code === "not_found") notFound();
    if (e instanceof CostError && e.code === "forbidden") redirect(`/jobs/${jobId}`);
    throw e;
  }
  return (
    <>
      <p><Link href={`/jobs/${jobId}`}>{en.jobOverview.backToJob(view.job.jobNumber)}</Link></p>
      <h1>{en.costs.title(view.job.jobNumber)}</h1>
      <CostsClient
        jobId={jobId}
        divisions={view.job.divisions}
        rights={view.rights}
        trades={view.trades}
        totals={view.totals}
        costs={view.costs?.map((c) => ({ ...c, createdAt: c.createdAt.toISOString() })) ?? null}
      />
    </>
  );
}
