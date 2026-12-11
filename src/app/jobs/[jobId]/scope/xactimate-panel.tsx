"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { en } from "@/i18n/en.ts";

type Item = { id: string; revision: number; status: string; estimateName: string | null; rcvCents: number | null; importedAt: string };
const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

/** Insurance jobs: upload the carrier's Xactimate PDF, then open its review screen. Shown to admin and the job's estimator. */
export function XactimatePanel({ jobId, estimates }: { jobId: string; estimates: Item[] }) {
  const t = en.xactimate;
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true); setError(null);
    const res = await fetch(`/api/jobs/${jobId}/xactimate`, { method: "POST", body: form }).catch(() => null);
    const body = res ? await res.json().catch(() => null) as { estimateId?: string; message?: string } | null : null;
    setBusy(false);
    if (!res?.ok || !body?.estimateId) { setError(body?.message ?? t.uploadFailed); return; }
    router.push(`/jobs/${jobId}/scope/xactimate/${body.estimateId}`);
  }

  return (
    <section className="panel">
      <h2>{t.panelTitle}</h2>
      <p className="muted small-text">{t.panelHelp}</p>
      {estimates.length === 0 ? <p className="muted">{t.noneYet}</p> : (
        <ul className="list">
          {estimates.map((e) => (
            <li key={e.id}>
              {t.revision(e.revision)}{e.estimateName ? ` · ${e.estimateName}` : ""}{e.rcvCents !== null ? ` · RCV ${money(e.rcvCents)}` : ""}
              {" · "}<span className="badge">{t.status[e.status] ?? e.status}</span>
              {" · "}<Link href={`/jobs/${jobId}/scope/xactimate/${e.id}`}>{t.review}</Link>
              {" · "}<a href={`/api/jobs/${jobId}/xactimate/${e.id}/pdf`} target="_blank" rel="noreferrer">{t.viewPdf}</a>
            </li>
          ))}
        </ul>
      )}
      <form className="row" onSubmit={upload}>
        <label className="small-text">{t.chooseFile}{" "}
          <input type="file" name="file" accept="application/pdf,.pdf" required />
        </label>
        <button disabled={busy}>{busy ? t.uploading : t.upload}</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
