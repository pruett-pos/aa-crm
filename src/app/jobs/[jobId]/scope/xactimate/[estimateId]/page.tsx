import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { xactimateDeps } from "@/lib/xactimate/index.ts";
import { XactimateError, loadReview } from "@/lib/xactimate/service.ts";
import { en } from "@/i18n/en.ts";
import { ReviewClient } from "./review-client.tsx";

// Admin, or the job's own estimator, on an insurance job. Shows A&A's costs, so it is never shown to anyone else.
export default async function XactimateReviewPage({ params }: { params: Promise<{ jobId: string; estimateId: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "admin" && user.role !== "estimator") redirect("/");
  const { jobId, estimateId } = await params;
  let data;
  try {
    data = await loadReview(xactimateDeps(), user, jobId, estimateId);
  } catch (e) {
    if (e instanceof XactimateError && e.code === "not_found") notFound();
    if (e instanceof XactimateError) redirect(`/jobs/${jobId}`);
    throw e;
  }
  return (
    <>
      <p><Link href={`/jobs/${jobId}/scope`}>{en.xactimate.backToScope}</Link></p>
      <h1>{en.xactimate.reviewTitle(data.estimate.revision)}</h1>
      <p className="muted">{en.xactimate.reviewHelp} <a href={`/api/jobs/${jobId}/xactimate/${estimateId}/pdf`} target="_blank" rel="noreferrer">{en.xactimate.viewPdf}</a></p>
      <ReviewClient jobId={jobId} data={JSON.parse(JSON.stringify(data))} />
    </>
  );
}
