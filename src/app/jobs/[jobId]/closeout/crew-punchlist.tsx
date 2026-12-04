"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { punchLabel, type CrewStrings } from "@/i18n/crew.ts";
import type { CloseoutView, ItemView } from "@/lib/closeout/logic.ts";
import { TakePhoto } from "../production/take-photo.tsx";

const day = (iso: string, lang: string) => new Date(iso).toLocaleDateString(lang === "ru" ? "ru-RU" : "en-US", { timeZone: "America/Chicago", year: "numeric", month: "short", day: "numeric" });

/** The punchlist on a phone: one big row per item (checkbox, label in the crew's language, Add photo), then Complete. */
export function CrewPunchlist({ view, t, lang }: { view: CloseoutView; t: CrewStrings; lang: string }) {
  const router = useRouter();
  const jobId = view.job.id;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const errText = (code?: string) => (t.punch.errors as Record<string, string>)[code ?? ""] ?? t.punch.errors.generic;

  async function call(url: string, method: string, body: unknown) {
    setBusy(true);
    setMsg(null);
    const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const out = ((await res?.json().catch(() => ({}))) ?? {}) as { error?: string };
    setBusy(false);
    if (!res?.ok) { setMsg({ ok: false, text: errText(res?.status === 429 ? "rate_limited" : out.error) }); return false; }
    return true;
  }
  const tick = async (i: ItemView) => { if (await call(`/api/jobs/${jobId}/punchlist/${i.id}`, "PATCH", { done: !i.done })) router.refresh(); };
  const complete = async () => { if (await call(`/api/jobs/${jobId}/punchlist`, "POST", { action: "complete" })) { setMsg({ ok: true, text: t.punch.completedNow }); router.refresh(); } };

  const groups = new Map<string, ItemView[]>();
  for (const i of view.items) groups.set(i.division ?? "", [...(groups.get(i.division ?? "") ?? []), i]);
  const order = [...groups.keys()].sort((a, b) => (a === "" ? -1 : b === "" ? 1 : 0));
  const trade = (d: string) => (t.divisions as Record<string, string>)[d] ?? d;
  const stageNote = view.items.length === 0 ? (view.job.stage === "closeout_punchlist" ? t.punch.noItems : t.punch.notStarted) : null;

  return (
    <section className="report field-work">
      <div className="report-head">
        <h2>{t.punch.title}</h2>
        {view.progress.total > 0 && <span className="muted">{t.punch.progress(view.progress.done, view.progress.total)}</span>}
      </div>
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
      {stageNote && <p className="muted">{stageNote}</p>}
      {!view.editable && view.items.length > 0 && <p className="muted">{t.punch.locked}</p>}

      {order.map((key) => (
        <div key={key || "job"}>
          <h3 className="small-heading">{key === "" ? t.punch.wholeJob : trade(key)}</h3>
          <ul className="punch-crew">
            {(groups.get(key) ?? []).map((i) => {
              const label = punchLabel(i, lang);
              return (
                <li key={i.id}>
                  <label className={i.done ? "punch-check done" : "punch-check"}>
                    <input type="checkbox" checked={i.done} disabled={busy || !i.canTick} onChange={() => tick(i)} />
                    <span>{label}</span>
                  </label>
                  {view.editable && i.canTick && (
                    <TakePhoto jobId={jobId} t={t.photo} label={t.photo.addPhoto} defaultCaption={`Punchlist: ${i.labelEn}`} />
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}

      {view.completed ? (
        <p className="ok" role="status">{t.punch.completed(view.completed.by, day(view.completed.at, lang))}</p>
      ) : view.items.length > 0 && view.editable && (
        <>
          <button type="button" className="punch-complete" disabled={busy || !view.canComplete} onClick={complete}>{t.punch.complete}</button>
          {!view.canComplete && <p className="muted">{t.punch.completeHelp}</p>}
        </>
      )}
    </section>
  );
}
