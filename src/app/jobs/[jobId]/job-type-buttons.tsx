"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { en } from "@/i18n/en.ts";

/** The Next step for a job booked as "not sure": two big buttons. */
export function JobTypeButtons({ jobId }: { jobId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function pick(jobType: "insurance" | "retail") {
    setBusy(true); setError(false);
    const res = await fetch(`/api/jobs/${jobId}/job-type`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobType }) }).catch(() => null);
    setBusy(false);
    if (res?.ok) router.refresh(); else setError(true);
  }
  return (
    <>
      <p className="next-step-label">{en.jobOverview.confirmJobType}</p>
      <div className="row">
        <button type="button" className="next-step-btn" disabled={busy} onClick={() => pick("insurance")}>{en.leads.intake.jobTypes.insurance}</button>
        <button type="button" className="next-step-btn" disabled={busy} onClick={() => pick("retail")}>{en.leads.intake.jobTypes.retail}</button>
      </div>
      {error && <p className="error" role="alert">{en.jobOverview.advanceFailed}</p>}
    </>
  );
}
