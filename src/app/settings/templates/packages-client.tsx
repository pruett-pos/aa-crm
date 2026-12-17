"use client";

import { useState } from "react";
import { en } from "@/i18n/en.ts";
import { DIVISIONS } from "@/lib/leads/types.ts";
import type { TemplatePackage } from "@/lib/estimating/package-service.ts";

type Me = { id: string; role: string };
/** The templates a package can point at (only what the form needs). */
type TemplateRow = { id: string; name: string; division: string; ownerId: string | null; tiered: boolean };
export type PackageWire = Omit<TemplatePackage, "createdAt" | "updatedAt" | "promotedAt"> & { createdAt: string; updatedAt: string; promotedAt: string | null };
type Form = { id: string | null; company: boolean; name: string; notes: string; picks: Record<string, string> };

const t = en.templates;
const p = en.templates.packages;
const tradeName = (d: string) => (en.leads.divisionNames as Record<string, string>)[d] ?? d;
const errText = (code?: string) => t.errors[code ?? ""] ?? t.errors.generic;
const covers = (x: PackageWire) => x.items.map((i) => tradeName(i.division)).join(" · ");

const blank = (company: boolean): Form => ({ id: null, company, name: "", notes: "", picks: {} });
const formOf = (x: PackageWire): Form => ({
  id: x.id, company: x.ownerId === null, name: x.name, notes: x.notes ?? "",
  picks: Object.fromEntries(x.items.map((i) => [i.division, i.templateId])),
});

/** Settings > Templates, under the templates: combined packages. A package only picks one existing template per trade. */
export function PackagesClient({ initial, templates, me }: { initial: PackageWire[]; templates: TemplateRow[]; me: Me }) {
  const isAdmin = me.role === "admin";
  const [items, setItems] = useState<PackageWire[]>(initial);
  const [form, setForm] = useState<Form | null>(null);
  const [readOnly, setReadOnly] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const canEdit = (x: PackageWire) => (x.ownerId === null ? isAdmin : x.ownerId === me.id);
  const company = items.filter((x) => x.ownerId === null);
  const mine = items.filter((x) => x.ownerId === me.id);
  const others = items.filter((x) => x.ownerId !== null && x.ownerId !== me.id);

  async function call(url: string, method: string, payload?: unknown): Promise<{ ok: boolean; out: { package?: PackageWire; error?: string; message?: string } }> {
    setBusy(true);
    setMsg(null);
    const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: payload ? JSON.stringify(payload) : undefined }).catch(() => null);
    const out = ((await res?.json().catch(() => ({}))) ?? {}) as { package?: PackageWire; error?: string; message?: string };
    setBusy(false);
    if (!res?.ok) setMsg({ ok: false, text: out.error === "invalid_template" && out.message ? out.message : errText(res?.status === 429 ? "rate_limited" : out.error) });
    return { ok: !!res?.ok, out };
  }
  const put = (x: PackageWire) => setItems((xs) => [...xs.filter((y) => y.id !== x.id), x].sort((a, b) => a.name.localeCompare(b.name)));

  async function save() {
    if (!form) return;
    const picked = DIVISIONS.filter((d) => form.picks[d]).map((d) => ({ division: d, templateId: form.picks[d] }));
    if (picked.length === 0) return setMsg({ ok: false, text: p.pickOne });
    const payload = { company: form.company, name: form.name, notes: form.notes || null, items: picked };
    const r = form.id ? await call(`/api/template-packages/${form.id}`, "PUT", payload) : await call("/api/template-packages", "POST", payload);
    if (r.ok && r.out.package) { put(r.out.package); setForm(null); setMsg({ ok: true, text: p.saved }); }
  }

  const row = (x: PackageWire) => (
    <li key={x.id}>
      {x.ownerId !== null && x.ownerId !== me.id && <span className="muted small-text">{t.others(x.ownerName ?? "?")} </span>}
      <strong>{x.name}</strong> <span className="muted small-text">· {covers(x)}</span>{" "}
      <button type="button" className="secondary small" disabled={busy} onClick={() => { setForm(formOf(x)); setReadOnly(!canEdit(x)); setMsg(null); }}>{canEdit(x) ? t.edit : t.view}</button>{" "}
      {canEdit(x) && (
        <button type="button" className="secondary small" disabled={busy} onClick={async () => {
          if (!window.confirm(p.removeConfirm(x.name))) return;
          const r = await call(`/api/template-packages/${x.id}`, "DELETE");
          if (r.ok) { setItems((xs) => xs.filter((y) => y.id !== x.id)); setMsg({ ok: true, text: p.deleted }); }
        }}>{t.remove}</button>
      )}
      {isAdmin && x.ownerId !== null && (
        <button type="button" className="secondary small" disabled={busy} onClick={async () => {
          if (!window.confirm(p.promoteConfirm(x.name))) return;
          const r = await call(`/api/template-packages/${x.id}/promote`, "POST");
          if (r.ok && r.out.package) { put(r.out.package); setMsg({ ok: true, text: p.promoted }); }
        }}>{p.promote}</button>
      )}
    </li>
  );

  if (form) {
    const f = form;
    const dis = readOnly || busy;
    // Company package: company templates only. Personal: company templates and this person's own.
    const offered = (d: string) => templates.filter((x) => x.division === d && (x.ownerId === null || (!f.company && x.ownerId === me.id)));
    return (
      <section className="report">
        <h2>{p.title}</h2>
        {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
        {readOnly && <p className="muted">{p.readOnly}</p>}
        <label htmlFor="pname">{p.name}</label>
        <input id="pname" value={f.name} maxLength={120} disabled={dis} onChange={(e) => setForm({ ...f, name: e.target.value })} />
        <div className="grid2">
          {DIVISIONS.map((d) => {
            const list = offered(d);
            const current = f.picks[d] ?? "";
            // A template no longer offered (e.g. someone else's, seen read-only) still shows by name.
            const stale = current && !list.some((x) => x.id === current) ? templates.find((x) => x.id === current) : null;
            return (
              <div key={d}>
                <label htmlFor={`pk-${d}`}>{p.templateFor(tradeName(d))}</label>
                <select id={`pk-${d}`} value={current} disabled={dis || (list.length === 0 && !current)}
                  onChange={(e) => setForm({ ...f, picks: { ...f.picks, [d]: e.target.value } })}>
                  <option value="">{list.length === 0 && !current ? p.noTemplatesForTrade : p.noTemplate}</option>
                  {stale && <option value={stale.id}>{stale.name}</option>}
                  {list.map((x) => <option key={x.id} value={x.id}>{x.name}{x.ownerId ? ` (${t.mine.toLowerCase()})` : ""}{x.tiered ? " · G/B/B" : ""}</option>)}
                </select>
              </div>
            );
          })}
        </div>
        <label htmlFor="pnotes">{p.notes}</label>
        <textarea id="pnotes" value={f.notes} maxLength={2000} rows={2} disabled={dis} onChange={(e) => setForm({ ...f, notes: e.target.value })} />
        <p className="muted small-text">{p.covers}: {DIVISIONS.filter((d) => f.picks[d]).map(tradeName).join(" · ") || "-"}</p>
        <p>
          {!readOnly && <><button type="button" disabled={busy} onClick={save}>{busy ? t.saving : t.save}</button>{" "}</>}
          <button type="button" className="secondary" disabled={busy} onClick={() => { setForm(null); setMsg(null); }}>{t.cancel}</button>
        </p>
      </section>
    );
  }

  return (
    <section className="report">
      <h2>{p.title}</h2>
      <p className="muted small-text">{p.help}</p>
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
      <p className="row">
        {isAdmin && <button type="button" onClick={() => { setForm(blank(true)); setReadOnly(false); setMsg(null); }}>{p.newCompany}</button>}
        <button type="button" className={isAdmin ? "secondary" : ""} onClick={() => { setForm(blank(false)); setReadOnly(false); setMsg(null); }}>{p.newPersonal}</button>
      </p>
      <h3>{p.company}</h3>
      {company.length === 0 ? <p className="muted">{p.none}</p> : <ul className="list">{company.map(row)}</ul>}
      <h3>{p.mine}</h3>
      {mine.length === 0 ? <p className="muted">{p.none}</p> : <ul className="list">{mine.map(row)}</ul>}
      {isAdmin && others.length > 0 && (<><h3>{p.personal}</h3><ul className="list">{others.map(row)}</ul></>)}
    </section>
  );
}
