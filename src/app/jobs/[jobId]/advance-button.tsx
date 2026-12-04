"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { en } from "@/i18n/en.ts";

/** The "Next step" button for steps that just move the job to its next stage (no other screen exists for them). */
export function AdvanceButton({ jobId, to, label }: { jobId: string; to: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function go() {
    setBusy(true); setError(false);
    const res = await fetch(`/api/jobs/${jobId}/advance`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to }),
    }).catch(() => null);
    if (res?.ok) { router.refresh(); setBusy(false); return; }
    setError(true); setBusy(false);
  }
  return (
    <>
      <button type="button" className="next-step-btn" disabled={busy} onClick={go}>{busy ? en.jobOverview.working : label}</button>
      {error && <p className="error" role="alert">{en.jobOverview.advanceFailed}</p>}
    </>
  );
}
