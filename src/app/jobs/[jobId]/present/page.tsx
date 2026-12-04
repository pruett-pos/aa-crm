import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { getScopeStore } from "@/lib/scopes/index.ts";
import { canWriteScopes } from "@/lib/scopes/service.ts";
import { getContractStore } from "@/lib/contracts/index.ts";
import { loadContractInfo } from "@/lib/contracts/load.ts";
import { presentationView } from "@/lib/contracts/present.ts";
import { PresentClient } from "./present-client.tsx";

// Customer-facing view on the estimator's tablet. Admin or the job's own estimator only.
// Only the whitelisted projection reaches the browser: no cost, margin or commission.
export default async function PresentPage({ params }: { params: Promise<{ jobId: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { jobId } = await params;
  const store = getScopeStore();
  const job = await store.getJob(jobId);
  if (!job) notFound();
  if (!canWriteScopes(user, job)) redirect(`/jobs/${jobId}`);

  const info = await loadContractInfo(getContractStore(), jobId);
  if (!info) notFound();
  const trades = presentationView(await store.listScopes(jobId), info.trades);
  return (
    <PresentClient
      jobId={jobId} trades={trades} hasDraft={info.document?.status === "draft"}
      signed={info.document?.status === "signed"}
    />
  );
}
