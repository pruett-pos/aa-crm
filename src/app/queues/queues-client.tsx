"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { en } from "@/i18n/en.ts";
import { JobLine } from "@/app/home/job-line.tsx";
import type { Queue, QueueItem } from "@/lib/queues/selection.ts";

function RowAction({ item }: { item: QueueItem }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const a = item.action;
  if (!a) return null;
  async function post(url: string, body: unknown, failed: string, after?: () => void) {
    setBusy(true); setError(null);
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error();
      after?.();
      router.refresh();
    } catch { setError(failed); } finally { setBusy(false); }
  }
  if (a.kind === "retryCompanyCam" || a.kind === "retryHover") {
    const vendor = a.kind === "retryHover" ? "hover" : "companycam";
    return (
      <div className="queue-actions">
        <button type="button" disabled={busy} onClick={() => post(`/api/jobs/${a.jobId}/${vendor}`, { action: "retry" }, en.queues.retry.failed)}>
          {busy ? en.queues.retry.working : en.queues.retry.button}
        </button>
        {error && <span role="alert" className="error">{error}</span>}
      </div>
    );
  }
  return (
    <div className="queue-actions">
      {!open ? (
        <button type="button" onClick={() => setOpen(true)}>{en.queues.followUp.button}</button>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void post(`/api/jobs/${a.jobId}/depreciation-followups`, { note }, en.queues.followUp.failed, () => { setOpen(false); setNote(""); }); }}>
          <label>{en.queues.followUp.label}
            <input value={note} maxLength={300} required placeholder={en.queues.followUp.placeholder} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button type="submit" disabled={busy || !note.trim()}>{busy ? en.queues.followUp.saving : en.queues.followUp.save}</button>{" "}
          <button type="button" onClick={() => setOpen(false)}>{en.queues.followUp.cancel}</button>
        </form>
      )}
      {error && <span role="alert" className="error">{error}</span>}
    </div>
  );
}

export function QueueList({ queue }: { queue: Queue }) {
  return (
    <section className="panel" aria-label={queue.title}>
      {queue.note && queue.key === "sync" && <p className="muted">{queue.note}</p>}
      {queue.count === 0 ? <p className="muted">{queue.empty}</p> : (
        <ul className="job-list">
          {queue.items.map((i) => (
            <li key={i.key} className={i.flagged ? "flagged" : undefined}>
              <JobLine href={i.href} title={i.title} subtitle={i.subtitle} note={i.note} stage={i.stage} step={i.nextStep} />
              {i.detail && <span className="muted home-item-sub">{i.detail}{i.flagged ? ` · ${en.queues.stale}` : ""}</span>}
              <RowAction item={i} />
            </li>
          ))}
          {queue.hiddenCount > 0 && <li className="muted">{en.queues.more(queue.hiddenCount)}</li>}
        </ul>
      )}
    </section>
  );
}
