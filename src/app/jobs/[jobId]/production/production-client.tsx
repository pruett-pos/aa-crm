"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { crewStrings, type CrewStrings } from "@/i18n/crew.ts";
import type { ProductionView, TradeView } from "@/lib/production/logic.ts";

const tradeName = (L: CrewStrings, d: string) => (L.divisions as Record<string, string>)[d] ?? d;
const errText = (L: CrewStrings, code?: string) => (L.production.errors as Record<string, string>)[code ?? ""] ?? L.production.errors.generic;
type Msg = { ok: boolean; text: string } | null;

export function ProductionClient({ view, lang }: { view: ProductionView; lang: string }) {
  const L = crewStrings(lang);
  const router = useRouter();
  const jobId = view.job.id;
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);

  async function send(url: string, method: string, body: unknown): Promise<{ ok: boolean; out: Record<string, unknown> }> {
    setBusy(true);
    setMsg(null);
    const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const out = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    setBusy(false);
    if (!res.ok) setMsg({ ok: false, text: errText(L, res.status === 429 ? "rate_limited" : (out.error as string | undefined)) });
    return { ok: res.ok, out };
  }

  // ----- material list: a color SKU for each "any color" line, an optional color note on the others -----
  const [colors, setColors] = useState<Record<string, string>>(() => Object.fromEntries(view.selectionLines.map((l) => [l.itemId, l.color ?? ""])));
  const [picks, setPicks] = useState<Record<string, string>>(() => Object.fromEntries(view.selectionLines.map((l) => [l.itemId, l.pickedProductId ?? ""])));
  async function saveColors() {
    const items = view.selectionLines.map((l) => l.familyId
      ? { itemId: l.itemId, productId: picks[l.itemId] || null }
      : { itemId: l.itemId, color: colors[l.itemId]?.trim() || null });
    const r = await send(`/api/jobs/${jobId}/selections`, "PUT", { items });
    if (r.ok) { setMsg({ ok: true, text: L.production.colorsSaved }); router.refresh(); }
  }

  // ----- admin override of the material-list gate, per trade -----
  const [overrideReason, setOverrideReason] = useState<Record<string, string>>({});
  async function override(division: string) {
    const r = await send(`/api/jobs/${jobId}/material-list/override`, "POST", { division, reason: overrideReason[division] ?? "" });
    if (r.ok) { setMsg({ ok: true, text: L.production.overrideSaved }); router.refresh(); }
  }
  const totalMissing = Object.values(view.missingPicks).reduce<number>((a, n) => a + (n ?? 0), 0);

  // ----- order -----
  const [po, setPo] = useState("");
  const [orderNotes, setOrderNotes] = useState("");
  async function recordOrder() {
    const r = await send(`/api/jobs/${jobId}/materials-order`, "POST", { poReference: po, notes: orderNotes || null });
    if (r.ok) { setMsg({ ok: true, text: L.production.orderRecorded }); setPo(""); router.refresh(); }
  }

  const ordered = view.job.materialsOrdered;
  const gateText = !view.job.contractSigned || !view.job.depositGateMet ? L.production.notReady : null;

  return (
    <div>
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
      {gateText && <p className="warn">{gateText}</p>}

      {/* Trades */}
      <h2>{L.production.tradesTitle}</h2>
      {view.trades.map((t) => <TradeCard lang={lang} key={t.division} t={t} view={view} send={send} busy={busy} setMsg={setMsg} refresh={() => router.refresh()} />)}

      {/* Materials */}
      {view.materials && (
        <section className="report">
          <div className="report-head">
            <h2>{L.production.materialsTitle}</h2>
            <span className="noprint small-text">
              <a href={`/api/jobs/${jobId}/materials?format=csv`}>{L.production.csv}</a>
            </span>
          </div>
          <p className="muted small-text">{L.production.materialsNote}</p>
          {totalMissing > 0 && <p className="warn small-text">{L.production.missingPicks(totalMissing)}</p>}
          {view.materials.sections.map((s) => (
            <div key={s.division}>
              <h3 className="small-heading">{tradeName(L, s.division)}: {s.packageTitle}</h3>
              <table className="lines">
                <thead>
                  <tr><th>{L.production.colItem}</th><th>{L.production.colSku}</th><th>{L.production.colColor}</th><th className="num">{L.production.colQty}</th><th>{L.production.colUnit}</th><th /></tr>
                </thead>
                <tbody>
                  {s.lines.map((l, i) => (
                    <tr key={i}>
                      <td>{l.needsPick ? <span className="warn">{L.production.notPickedYet(l.description)}</span> : l.description}</td>
                      <td>{l.sku ?? <span className="muted">{L.production.noColor}</span>}</td>
                      <td>{l.color ?? <span className="muted">{L.production.noColor}</span>}</td>
                      <td className="num">{l.quantity}</td><td>{l.unit}</td>
                      <td>{l.specialOrder && <span className="badge">{L.production.special}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
          <p className="noprint"><button type="button" className="secondary small" onClick={() => window.print()}>{L.production.print}</button></p>
        </section>
      )}

      {/* Material list picks (estimator and admin). Locked once the materials are ordered. */}
      {view.rights.canEditSelections && view.selectionLines.length > 0 && (
        <div className="panel noprint" id="material-list">
          <h2>{L.production.colorsTitle}</h2>
          <p className="muted small-text">{ordered ? L.production.locked : L.production.colorsHelp}</p>
          <table className="lines">
            <tbody>
              {view.selectionLines.map((l) => (
                <tr key={l.itemId}>
                  <td>{tradeName(L, l.division)}</td>
                  <td>{l.description}{l.familyId && <> <span className="badge">{L.production.anyColorLine}</span></>}</td>
                  <td className="num">{l.quantity} {l.unit}</td>
                  <td>
                    {l.familyId ? (
                      <select aria-label={`${l.description}: ${L.production.pickSku}`} value={picks[l.itemId] ?? ""} disabled={!!ordered}
                        onChange={(e) => setPicks((p) => ({ ...p, [l.itemId]: e.target.value }))}>
                        <option value="">{L.production.pickSku}</option>
                        {l.options.map((o) => <option key={o.id} value={o.id}>{o.name}{o.sku ? ` (${o.sku})` : ""}</option>)}
                      </select>
                    ) : (
                      <input aria-label={`${l.description} ${L.production.colColor}`} placeholder={L.production.colorPlaceholder} maxLength={60} disabled={!!ordered}
                        value={colors[l.itemId] ?? ""} onChange={(e) => setColors((c) => ({ ...c, [l.itemId]: e.target.value }))} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!ordered && <div className="row"><button onClick={saveColors} disabled={busy}>{L.production.saveColors}</button></div>}
        </div>
      )}

      {/* Overrides already given, and the admin's override for a trade still missing SKUs */}
      {(view.overrides.length > 0 || (view.canOverride && totalMissing > 0)) && (
        <div className="panel noprint">
          <h2>{L.production.overrideTitle}</h2>
          {view.overrides.map((o) => (
            <p key={o.division} className="small-text">{tradeName(L, o.division)}: {L.production.overridden(o.actorName, o.reason)}</p>
          ))}
          {view.canOverride && Object.entries(view.missingPicks).filter(([, n]) => (n ?? 0) > 0).map(([d, n]) => (
            <div key={d}>
              <p className="muted small-text">{L.production.overrideHelp}</p>
              <p className="small-text">{tradeName(L, d)}: {L.production.missingPicks(n ?? 0)}</p>
              <label htmlFor={`ovr-${d}`}>{L.production.overrideReason}</label>
              <input id={`ovr-${d}`} maxLength={500} value={overrideReason[d] ?? ""} onChange={(e) => setOverrideReason((r) => ({ ...r, [d]: e.target.value }))} />
              <div className="row">
                <button className="secondary small" disabled={busy || (overrideReason[d] ?? "").trim().length < 5} onClick={() => override(d)}>{L.production.overrideButton}</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Order (estimator and admin) */}
      {view.rights.canViewAll && (
        <div className="panel noprint">
          <h2>{L.production.orderTitle}</h2>
          {ordered ? (
            <p className="ok">{L.production.orderedOn(ordered.at.slice(0, 10), ordered.poReference)}</p>
          ) : view.rights.canOrderMaterials ? (
            <>
              <p className="muted small-text">{L.production.poHelp}</p>
              <label htmlFor="po">{L.production.poLabel}</label>
              <input id="po" value={po} maxLength={60} onChange={(e) => setPo(e.target.value)} />
              <label htmlFor="po-notes">{L.production.orderNotes}</label>
              <input id="po-notes" value={orderNotes} maxLength={300} onChange={(e) => setOrderNotes(e.target.value)} />
              <div className="row"><button onClick={recordOrder} disabled={busy || po.trim() === ""}>{busy ? L.production.ordering : L.production.recordOrder}</button></div>
            </>
          ) : <p className="muted">{gateText ?? ""}</p>}
        </div>
      )}
    </div>
  );
}

function TradeCard(props: {
  t: TradeView; view: ProductionView; lang: string; busy: boolean; refresh: () => void; setMsg: (m: Msg) => void;
  send: (url: string, method: string, body: unknown) => Promise<{ ok: boolean; out: Record<string, unknown> }>;
}) {
  const { t, view, send, busy, setMsg, refresh, lang } = props;
  const L = crewStrings(lang);
  const [date, setDate] = useState(t.installDate ?? "");
  const [crew, setCrew] = useState(t.crewLeaderId ?? "");
  const url = `/api/jobs/${view.job.id}/production/${t.division}`;
  const r = t.rights;

  async function act(body: Record<string, unknown>) {
    const res = await send(url, "POST", body);
    if (!res.ok) return;
    const conflicts = (res.out.conflicts as { jobNumber: number; division: string }[] | undefined) ?? [];
    const crewName = view.crewLeaders.find((c) => c.id === crew)?.fullName ?? L.production.thatCrew;
    setMsg(conflicts.length
      ? { ok: false, text: L.production.conflict(crewName, conflicts.map((c) => L.production.conflictItem(c.jobNumber, tradeName(L, c.division))).join(", ")) }
      : { ok: true, text: L.production.saved });
    refresh();
  }

  return (
    <div className="panel">
      <h2>{tradeName(L, t.division)} <span className="badge">{L.production.status[t.status]}</span></h2>
      <dl>
        <div><dt>{L.production.installDate}</dt><dd>{t.installDate ?? "-"}</dd></div>
        <div><dt>{L.production.crewLeader}</dt><dd>{t.crewLeaderName ?? <span className="muted">{L.production.noCrew}</span>}</dd></div>
      </dl>

      {(r.canPropose || r.canConfirm) && (
        <div className="row noprint">
          <label htmlFor={`d-${t.division}`}>{L.production.installDate}</label>
          <input id={`d-${t.division}`} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          {r.canConfirm && (
            <select aria-label={L.production.crewLeader} value={crew} onChange={(e) => setCrew(e.target.value)}>
              <option value="">{L.production.pickCrew}</option>
              {view.crewLeaders.map((c) => <option key={c.id} value={c.id}>{c.fullName}</option>)}
            </select>
          )}
        </div>
      )}
      <div className="row noprint">
        {r.canPropose && !r.canConfirm && (
          <button className="secondary small" disabled={busy || !date} onClick={() => act({ action: "propose", installDate: date })}>{L.production.propose}</button>
        )}
        {r.canConfirm && (
          <button className="small" disabled={busy || !crew || !date} onClick={() => act({ action: "confirm", installDate: date, crewLeaderId: crew })}>
            {t.status === "scheduled" ? L.production.reschedule : L.production.confirm}
          </button>
        )}
        {r.canStart && <button className="small" disabled={busy} onClick={() => act({ action: "start" })}>{L.production.start}</button>}
        {r.canComplete && <button className="small" disabled={busy} onClick={() => act({ action: "complete" })}>{L.production.complete}</button>}
      </div>
      {!view.job.materialsOrdered && t.status === "proposed" && !r.canConfirm && view.rights.canViewAll && (
        <p className="muted small-text">{L.production.waitingForOrder}</p>
      )}
    </div>
  );
}
