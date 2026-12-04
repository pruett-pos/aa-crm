"use client";

import { useCallback, useEffect, useState } from "react";
import { crewStrings, type CrewStrings } from "@/i18n/crew.ts";
import { TakePhoto } from "./take-photo.tsx";
import type { PhotosView } from "@/lib/companycam/logic.ts";

type Data = (PhotosView & { canManage?: boolean; canUnlink?: boolean; canUpload?: boolean }) | { state: "failed" };
type Found = { id: string; name: string | null; address: string; linkedToJob: boolean };
type Msg = { ok: boolean; text: string } | null;
const errText = (L: CrewStrings, code?: string) => (L.photos.errors as Record<string, string>)[code ?? ""] ?? L.photos.errors.generic;

export function PhotosPanel({ jobId, lang }: { jobId: string; lang: string }) {
  const L = crewStrings(lang);
  const [data, setData] = useState<Data | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found[] | null>(null);
  const [broken, setBroken] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    const res = await fetch(`/api/jobs/${jobId}/photos`).catch(() => null);
    setData(res?.ok ? ((await res.json()) as Data) : { state: "failed" });
  }, [jobId]);
  useEffect(() => { void load(); }, [load]);

  async function act(body: unknown, okText: string) {
    setBusy(true);
    setMsg(null);
    const res = await fetch(`/api/jobs/${jobId}/companycam`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const out = (await res?.json().catch(() => ({}))) as { error?: string } | undefined;
    setBusy(false);
    if (res?.ok) { setMsg({ ok: true, text: okText }); setFound(null); await load(); }
    else setMsg({ ok: false, text: errText(L, res?.status === 429 ? "rate_limited" : out?.error) });
  }

  async function search() {
    setBusy(true);
    setMsg(null);
    const res = await fetch(`/api/jobs/${jobId}/companycam/search?q=${encodeURIComponent(q)}`).catch(() => null);
    const out = (await res?.json().catch(() => ({}))) as { projects?: Found[]; error?: string } | undefined;
    setBusy(false);
    if (res?.ok) setFound(out?.projects ?? []);
    else setMsg({ ok: false, text: errText(L, res?.status === 429 ? "rate_limited" : out?.error) });
  }

  if (!data) return <section className="report"><h2>{L.photos.title}</h2><p className="muted">{L.photos.loading}</p></section>;
  if (data.state === "failed") return <section className="report"><h2>{L.photos.title}</h2><p className="muted">{L.photos.unavailable}</p></section>;

  const canManage = data.canManage === true;
  const projectUrl = data.state === "ok" || data.state === "error" ? data.projectUrl : null;

  return (
    <section className="report">
      <h2>{L.photos.title}</h2>
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}

      {data.state === "not_configured" && <p className="muted">{L.photos.notConfigured}</p>}

      {data.state === "not_linked" && (
        <>
          <p className="muted">
            {data.status === "pending" ? L.photos.pending : data.status === "error" && data.error ? L.photos.failedWithError(data.error) : L.photos.notLinked}
          </p>
          {canManage && (
            <>
              <p className="noprint">
                <button type="button" disabled={busy} onClick={() => act({ action: "create" }, L.photos.requested)}>
                  {data.status === "error" ? L.photos.retry : L.photos.create}
                </button>
              </p>
              <LinkExisting L={L} q={q} setQ={setQ} search={search} found={found} busy={busy} link={(id) => act({ action: "link", projectId: id }, L.photos.linked)} />
            </>
          )}
        </>
      )}

      {(data.state === "ok" || data.state === "error") && (
        <>
          <p>
            {projectUrl && <a href={projectUrl} target="_blank" rel="noopener noreferrer">{L.photos.open}</a>}
            {data.state === "ok" && <span className="muted"> · {L.photos.count(data.count, data.hasMore)}</span>}
          </p>
          {data.state === "error" && <p className="muted">{L.photos.unavailable}</p>}
          {data.canUpload && <TakePhoto jobId={jobId} t={L.photo} onDone={() => void load()} />}
          {data.state === "ok" && data.photos.length === 0 && <p className="muted">{L.photos.none}</p>}
          {data.state === "ok" && data.photos.length > 0 && (
            <>
              <p className="small-text muted">{L.photos.latest}</p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {data.photos.filter((p) => !broken.has(p.id)).map((p) => (
                  <a key={p.id} href={projectUrl ?? undefined} target="_blank" rel="noopener noreferrer">
                    {/* Thumbnails come from CompanyCam; if one fails to load it is simply hidden. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p.thumbnailUrl} alt="" width={96} height={96} loading="lazy" referrerPolicy="no-referrer" style={{ objectFit: "cover", borderRadius: 4 }}
                      onError={() => setBroken((s) => new Set(s).add(p.id))} />
                  </a>
                ))}
              </div>
            </>
          )}
          {data.canUnlink && (
            <p className="noprint">
              <button type="button" disabled={busy} onClick={() => { if (window.confirm(L.photos.unlinkConfirm)) void act({ action: "unlink" }, L.photos.unlinked); }}>
                {L.photos.unlink}
              </button>
            </p>
          )}
        </>
      )}
    </section>
  );
}

function LinkExisting(p: { L: CrewStrings; q: string; setQ: (s: string) => void; search: () => void; found: Found[] | null; busy: boolean; link: (id: string) => void }) {
  const { L } = p;
  return (
    <details className="noprint">
      <summary>{L.photos.linkExisting}</summary>
      <label>
        {L.photos.searchLabel}
        <input value={p.q} maxLength={80} onChange={(e) => p.setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") p.search(); }} />
      </label>{" "}
      <button type="button" disabled={p.busy || p.q.trim().length < 3} onClick={p.search}>{L.photos.searchButton}</button>
      {p.found && p.found.length === 0 && <p className="muted">{L.photos.noResults}</p>}
      {p.found && p.found.map((f) => (
        <p key={f.id}>
          {f.name ?? f.address} <span className="muted">· {f.address}</span>{" "}
          {f.linkedToJob ? <span className="muted">{L.photos.linkedElsewhere}</span> : <button type="button" disabled={p.busy} onClick={() => p.link(f.id)}>{L.photos.link}</button>}
        </p>
      ))}
    </details>
  );
}
