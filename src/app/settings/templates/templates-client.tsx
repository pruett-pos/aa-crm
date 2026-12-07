"use client";

import { useState } from "react";
import { en } from "@/i18n/en.ts";
import { ProductPicker } from "@/app/components/product-picker.tsx";
import { DIVISIONS } from "@/lib/leads/types.ts";
import { MEASURE_KEYS, type AutoSpec, type QtyMode, type Template, type TemplateLine } from "@/lib/estimating/templates.ts";
import { TIERS, type LineKind, type Tier } from "@/lib/scopes/types.ts";

type Me = { id: string; role: string };
type Prod = { id: string; name: string; unit: string; active: boolean };
type Wire = Omit<Template, "createdAt" | "updatedAt" | "promotedAt"> & { createdAt: string; updatedAt: string; promotedAt: string | null };

/** What the form holds: numbers as typed text, turned into the API's shape on save. */
type LineForm = {
  tier: Tier | null; enabled: boolean; kind: LineKind; productId: string | null; familyId: string | null; description: string; unit: string; rate: string;
  qtyMode: QtyMode; measureKey: AutoSpec["measureKey"]; factor: string; factorOp: AutoSpec["factorOp"]; waste: string; rounding: AutoSpec["rounding"]; fixedQty: string;
};
type Form = { id: string | null; company: boolean; name: string; division: string; tiered: boolean; notes: string; ballparkDefault: boolean; lines: LineForm[] };

const t = en.templates;
const tradeName = (d: string) => (en.leads.divisionNames as Record<string, string>)[d] ?? d;
const errText = (code?: string) => t.errors[code ?? ""] ?? t.errors.generic;
const numText = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

const newLine = (kind: LineKind): LineForm => ({
  tier: null, enabled: true, kind, productId: null, familyId: null, description: "", unit: kind === "material" ? "" : "ea", rate: "",
  qtyMode: kind === "material" ? "measure" : "site", measureKey: "roof_squares", factor: "1", factorOp: kind === "material" ? "covers" : "per",
  waste: "0", rounding: kind === "material" ? "up" : "two_decimals", fixedQty: "",
});
const lineForm = (l: TemplateLine): LineForm => ({
  tier: l.tier, enabled: l.enabled, kind: l.kind, productId: l.productId, familyId: l.familyId ?? null, description: l.description ?? "", unit: l.unit ?? "",
  rate: l.unitCostCents === null ? "" : (l.unitCostCents / 100).toFixed(2), qtyMode: l.qtyMode,
  measureKey: l.auto?.measureKey ?? "roof_squares", factor: numText(l.auto?.factor ?? 1), factorOp: l.auto?.factorOp ?? "per",
  waste: numText((l.auto?.wasteBps ?? 0) / 100), rounding: l.auto?.rounding ?? "up", fixedQty: numText(l.fixedQty),
});
const formOf = (x: Wire): Form => ({
  id: x.id, company: x.ownerId === null, name: x.name, division: x.division, tiered: x.tiered, notes: x.notes ?? "", ballparkDefault: x.ballparkDefault,
  lines: x.lines.map(lineForm),
});
const blank = (company: boolean): Form => ({ id: null, company, name: "", division: "roofing", tiered: false, notes: "", ballparkDefault: false, lines: [] });

/** The API body. Bad numbers go through as NaN-free values the server refuses with a clear reason. */
function body(f: Form) {
  const n = (s: string) => (s.trim() === "" ? null : Number(s));
  return {
    company: f.company, name: f.name, division: f.division, tiered: f.tiered, notes: f.notes || null, ballparkDefault: f.ballparkDefault,
    lines: f.lines.map((l) => ({
      tier: f.tiered ? l.tier : null, enabled: l.enabled, kind: l.kind,
      productId: l.kind === "material" && !l.familyId ? l.productId : null,
      familyId: l.kind === "material" ? l.familyId : null,
      description: l.kind === "material" ? null : l.description,
      unit: l.kind === "material" ? null : l.unit,
      unitCostCents: l.kind === "material" ? null : (n(l.rate) === null ? null : Math.round(Number(l.rate) * 100)),
      qtyMode: l.qtyMode,
      auto: l.qtyMode === "measure"
        ? { measureKey: l.measureKey, factor: Number(l.factor) || 0, factorOp: l.factorOp, wasteBps: Math.round((Number(l.waste) || 0) * 100), rounding: l.rounding }
        : null,
      fixedQty: l.qtyMode === "fixed" ? n(l.fixedQty) ?? 0 : null,
    })),
  };
}

export function TemplatesClient({ initial, products, me }: { initial: Wire[]; products: Prod[]; me: Me }) {
  const isAdmin = me.role === "admin";
  const [items, setItems] = useState<Wire[]>(initial);
  const [known, setKnown] = useState<Record<string, Prod>>(() => Object.fromEntries(products.map((p) => [p.id, p])));
  const [form, setForm] = useState<Form | null>(null);
  const [readOnly, setReadOnly] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const canEdit = (x: Wire) => (x.ownerId === null ? isAdmin : x.ownerId === me.id);
  const company = items.filter((x) => x.ownerId === null);
  const mine = items.filter((x) => x.ownerId === me.id);
  const others = items.filter((x) => x.ownerId !== null && x.ownerId !== me.id);

  async function call(url: string, method: string, payload?: unknown): Promise<{ ok: boolean; out: { template?: Wire; error?: string; message?: string } }> {
    setBusy(true);
    setMsg(null);
    const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: payload ? JSON.stringify(payload) : undefined }).catch(() => null);
    const out = ((await res?.json().catch(() => ({}))) ?? {}) as { template?: Wire; error?: string; message?: string };
    setBusy(false);
    if (!res?.ok) setMsg({ ok: false, text: (out.error === "invalid_template" || out.error === "in_use") && out.message ? out.message : errText(res?.status === 429 ? "rate_limited" : out.error) });
    return { ok: !!res?.ok, out };
  }
  const put = (x: Wire) => setItems((xs) => [...xs.filter((y) => y.id !== x.id).map((y) => (x.ballparkDefault ? { ...y, ballparkDefault: false } : y)), x].sort((a, b) => a.name.localeCompare(b.name)));

  async function save() {
    if (!form) return;
    const r = form.id ? await call(`/api/templates/${form.id}`, "PUT", body(form)) : await call("/api/templates", "POST", body(form));
    if (r.ok && r.out.template) { put(r.out.template); setForm(null); setMsg({ ok: true, text: t.created }); }
  }

  const setLine = (i: number, patch: Partial<LineForm>) => form && setForm({ ...form, lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const move = (i: number, d: -1 | 1) => {
    if (!form) return;
    const j = i + d;
    if (j < 0 || j >= form.lines.length) return;
    const lines = [...form.lines];
    [lines[i], lines[j]] = [lines[j], lines[i]];
    setForm({ ...form, lines });
  };

  const row = (x: Wire) => (
    <li key={x.id}>
      {x.ownerId !== null && x.ownerId !== me.id && <span className="muted small-text">{t.others(x.ownerName ?? "?")} </span>}
      <strong>{x.name}</strong> <span className="muted small-text">· {tradeName(x.division)}{x.tiered ? " · G/B/B" : ""} · {x.lines.length} {t.lines.toLowerCase()}</span>
      {x.ballparkDefault && <span className="badge"> {t.ballparkBadge}</span>}
      {x.source === "roofing_assemblies" && <span className="muted small-text"> · {t.fromAssemblies}</span>}{" "}
      <button type="button" className="secondary small" disabled={busy} onClick={() => { setForm(formOf(x)); setReadOnly(!canEdit(x)); setMsg(null); }}>{canEdit(x) ? t.edit : t.view}</button>{" "}
      {canEdit(x) && (
        <button type="button" className="secondary small" disabled={busy} onClick={async () => {
          if (!window.confirm(t.removeConfirm(x.name))) return;
          const r = await call(`/api/templates/${x.id}`, "DELETE");
          if (r.ok) { setItems((xs) => xs.filter((y) => y.id !== x.id)); setMsg({ ok: true, text: t.deleted }); }
        }}>{t.remove}</button>
      )}
      {isAdmin && x.ownerId !== null && (
        <button type="button" className="secondary small" disabled={busy} onClick={async () => {
          if (!window.confirm(t.promoteConfirm(x.name))) return;
          const r = await call(`/api/templates/${x.id}/promote`, "POST");
          if (r.ok && r.out.template) { put(r.out.template); setMsg({ ok: true, text: t.promoted }); }
        }}>{t.promote}</button>
      )}
    </li>
  );

  if (form) {
    const f = form;
    const dis = readOnly || busy;
    return (
      <section className="report">
        {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
        {readOnly && <p className="muted">{t.readOnly}</p>}
        <div className="grid2">
          <div><label htmlFor="tname">{t.name}</label><input id="tname" value={f.name} maxLength={120} disabled={dis} onChange={(e) => setForm({ ...f, name: e.target.value })} /></div>
          <div>
            <label htmlFor="ttrade">{t.trade}</label>
            <select id="ttrade" value={f.division} disabled={dis} onChange={(e) => setForm({ ...f, division: e.target.value, ballparkDefault: e.target.value === "roofing" && f.ballparkDefault })}>
              {DIVISIONS.map((d) => <option key={d} value={d}>{tradeName(d)}</option>)}
            </select>
          </div>
        </div>
        <label className="check"><input type="checkbox" checked={f.tiered} disabled={dis} onChange={(e) => setForm({ ...f, tiered: e.target.checked })} /> {t.tiered}</label>
        <p className="muted small-text">{t.tieredHelp}</p>
        {f.company && f.division === "roofing" && (
          <label className="check"><input type="checkbox" checked={f.ballparkDefault} disabled={dis} onChange={(e) => setForm({ ...f, ballparkDefault: e.target.checked })} /> {t.ballpark} <span className="muted small-text">({t.ballparkHelp})</span></label>
        )}
        <div><label htmlFor="tnotes">{t.notes}</label><textarea id="tnotes" rows={2} maxLength={2000} value={f.notes} disabled={dis} onChange={(e) => setForm({ ...f, notes: e.target.value })} /></div>

        <h2>{t.lines}</h2>
        <p className="muted small-text">{t.measureNote}</p>
        <div style={{ overflowX: "auto" }}>
          <table className="lines">
            <thead><tr>{f.tiered && <th>{t.tier}</th>}<th>{t.product}</th><th>{t.quantity}</th><th>{t.enabled}</th><th /></tr></thead>
            <tbody>
              {f.lines.map((l, i) => (
                <tr key={i}>
                  {f.tiered && (
                    <td>
                      <select aria-label={t.tier} value={l.tier ?? ""} disabled={dis} onChange={(e) => setLine(i, { tier: (e.target.value || null) as Tier | null })}>
                        <option value="">{t.allTiers}</option>
                        {TIERS.map((x) => <option key={x} value={x}>{en.scope.tiers[x]}</option>)}
                      </select>
                    </td>
                  )}
                  <td>
                    <span className="muted small-text">{en.scope.kindLabels[l.kind]}</span>
                    {l.kind === "material" ? (
                      readOnly ? <div>{l.familyId ? `${known[l.familyId]?.name ?? "?"} · ${en.productSearch.anyColor}` : l.productId ? known[l.productId]?.name ?? "?" : "-"}</div> : (
                        <ProductPicker label={en.scope.product} allowInactive={isAdmin}
                          families
                          selectedLabel={l.familyId && known[l.familyId]
                            ? `${known[l.familyId].name} (${known[l.familyId].unit}) · ${en.productSearch.anyColor}`
                            : l.productId && known[l.productId] ? `${known[l.productId].name} (${known[l.productId].unit})` : ""}
                          onPick={(p) => {
                            setKnown((k) => ({ ...k, [p.id]: { id: p.id, name: p.name, unit: p.unit, active: p.active } }));
                            setLine(i, p.kind === "family" ? { familyId: p.id, productId: null } : { productId: p.id, familyId: null });
                          }} />
                      )
                    ) : (
                      <div className="row">
                        <input aria-label={en.scope.description} value={l.description} maxLength={200} disabled={dis} onChange={(e) => setLine(i, { description: e.target.value })} />
                        <input aria-label={t.unit} value={l.unit} size={4} maxLength={8} disabled={dis} onChange={(e) => setLine(i, { unit: e.target.value })} />
                        <input aria-label={t.rate} placeholder={t.rate} inputMode="decimal" size={8} value={l.rate} disabled={dis} onChange={(e) => setLine(i, { rate: e.target.value })} />
                      </div>
                    )}
                  </td>
                  <td>
                    <select aria-label={t.quantity} value={l.qtyMode} disabled={dis} onChange={(e) => setLine(i, { qtyMode: e.target.value as QtyMode })}>
                      {(["measure", "fixed", "site"] as const).map((m) => <option key={m} value={m}>{t.mode[m]}</option>)}
                    </select>
                    {l.qtyMode === "measure" && (
                      <div className="row small-text">
                        <select aria-label={t.measure} value={l.measureKey} disabled={dis} onChange={(e) => setLine(i, { measureKey: e.target.value as AutoSpec["measureKey"] })}>
                          {MEASURE_KEYS.map((k) => <option key={k} value={k}>{t.measures[k]}</option>)}
                        </select>
                        <select aria-label={t.factor} value={l.factorOp} disabled={dis} onChange={(e) => setLine(i, { factorOp: e.target.value as AutoSpec["factorOp"] })}>
                          <option value="per">{t.factorOp.per}</option><option value="covers">{t.factorOp.covers}</option>
                        </select>
                        <input aria-label={t.factor} inputMode="decimal" size={5} value={l.factor} disabled={dis} onChange={(e) => setLine(i, { factor: e.target.value })} />
                        <label>{t.waste} <input aria-label={t.waste} inputMode="decimal" size={3} value={l.waste} disabled={dis} onChange={(e) => setLine(i, { waste: e.target.value })} /></label>
                        <select aria-label={t.rounding.up} value={l.rounding} disabled={dis} onChange={(e) => setLine(i, { rounding: e.target.value as AutoSpec["rounding"] })}>
                          <option value="up">{t.rounding.up}</option><option value="two_decimals">{t.rounding.two_decimals}</option>
                        </select>
                      </div>
                    )}
                    {l.qtyMode === "fixed" && <input aria-label={t.fixedQty} inputMode="decimal" size={6} value={l.fixedQty} disabled={dis} onChange={(e) => setLine(i, { fixedQty: e.target.value })} />}
                  </td>
                  <td><input type="checkbox" aria-label={t.enabled} checked={l.enabled} disabled={dis} onChange={(e) => setLine(i, { enabled: e.target.checked })} /></td>
                  <td>
                    {!readOnly && (
                      <>
                        <button type="button" className="secondary small" aria-label={t.moveUp} onClick={() => move(i, -1)}>↑</button>{" "}
                        <button type="button" className="secondary small" aria-label={t.moveDown} onClick={() => move(i, 1)}>↓</button>{" "}
                        <button type="button" className="secondary small" onClick={() => setForm({ ...f, lines: f.lines.filter((_, j) => j !== i) })}>{t.removeLine}</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!readOnly && (
          <div className="row">
            <button type="button" className="secondary small" onClick={() => setForm({ ...f, lines: [...f.lines, newLine("material")] })}>{t.addMaterial}</button>
            <button type="button" className="secondary small" onClick={() => setForm({ ...f, lines: [...f.lines, newLine("labor")] })}>{t.addLabor}</button>
            <button type="button" className="secondary small" onClick={() => setForm({ ...f, lines: [...f.lines, newLine("misc")] })}>{t.addMisc}</button>
          </div>
        )}
        <p>
          {!readOnly && <><button type="button" disabled={busy} onClick={save}>{busy ? t.saving : t.save}</button>{" "}</>}
          <button type="button" className="secondary" disabled={busy} onClick={() => { setForm(null); setMsg(null); }}>{t.cancel}</button>
        </p>
      </section>
    );
  }

  return (
    <div>
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
      <p className="row">
        {isAdmin && <button type="button" onClick={() => { setForm(blank(true)); setReadOnly(false); }}>{t.newCompany}</button>}
        <button type="button" className={isAdmin ? "secondary" : ""} onClick={() => { setForm(blank(false)); setReadOnly(false); }}>{t.newPersonal}</button>
      </p>
      <section className="report">
        <h2>{t.company}</h2>
        {company.length === 0 ? <p className="muted">{t.none}</p> : <ul className="list">{company.map(row)}</ul>}
      </section>
      <section className="report">
        <h2>{t.mine}</h2>
        {mine.length === 0 ? <p className="muted">{t.none}</p> : <ul className="list">{mine.map(row)}</ul>}
      </section>
      {isAdmin && others.length > 0 && (
        <section className="report">
          <h2>{t.personal}</h2>
          <ul className="list">{others.map(row)}</ul>
        </section>
      )}
    </div>
  );
}
