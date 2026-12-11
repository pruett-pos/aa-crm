"use client";

import { useState } from "react";
import { en } from "@/i18n/en.ts";
import type { LaborRate } from "@/lib/xactimate/store.ts";
import type { Mapping } from "@/lib/xactimate/types.ts";
import { MappingEditor, type KnownProduct, type MappingValue } from "@/app/components/xactimate-mapping-editor.tsx";

type Row = Mapping & { updatedAt: string };

export function MappingsClient(props: { initial: Row[]; products: KnownProduct[]; laborRates: LaborRate[] }) {
  const t = en.xactimate;
  const [rows, setRows] = useState<Row[]>(props.initial);
  const [known, setKnown] = useState<Record<string, KnownProduct>>(() => Object.fromEntries(props.products.map((p) => [p.id, p])));
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ description: string; unit: string } & MappingValue>({ description: "", unit: "", items: [], noCost: false });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const open = (r: Row | null) => {
    setMsg(null);
    setEditing(r?.matchKey ?? "__new__");
    setDraft(r ? { description: r.description, unit: r.unit ?? "", items: r.items, noCost: r.noCost } : { description: "", unit: "", items: [], noCost: false });
  };
  async function save() {
    const res = await fetch("/api/settings/xactimate-mappings", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ description: draft.description, unit: draft.unit.trim() || null, items: draft.items, noCost: draft.noCost }),
    }).catch(() => null);
    const body = res ? await res.json().catch(() => null) : null;
    if (!res?.ok) { setMsg({ ok: false, text: body?.message ?? en.scope.saveFailed }); return; }
    const saved = body as Mapping;
    setRows((rs) => [...rs.filter((r) => r.matchKey !== saved.matchKey && r.matchKey !== editing), { ...saved, updatedAt: new Date().toISOString() }].sort((a, b) => a.description.localeCompare(b.description)));
    setEditing(null);
    setMsg({ ok: true, text: t.saved });
  }
  async function remove(r: Row) {
    if (!window.confirm(t.deleteConfirm(r.description))) return;
    const res = await fetch(`/api/settings/xactimate-mappings?key=${encodeURIComponent(r.matchKey)}`, { method: "DELETE" }).catch(() => null);
    if (res?.ok) setRows((rs) => rs.filter((x) => x.matchKey !== r.matchKey));
  }
  const describe = (r: Row) => r.noCost ? t.noCost : r.items.map((i) => i.kind === "material" ? `${known[i.productId]?.name ?? "?"} × ${i.factor}` : `${i.description} ($${(i.unitCostCents / 100).toFixed(2)}/${i.unit}) × ${i.factor}`).join("; ");

  const editor = (
    <div className="panel">
      <label htmlFor="xdesc">{t.xactDescription}</label>
      <input id="xdesc" value={draft.description} onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))} />
      <label htmlFor="xunit">{t.cols.unit}</label>
      <input id="xunit" className="unit" value={draft.unit} onChange={(e) => setDraft((d) => ({ ...d, unit: e.target.value }))} />
      <MappingEditor value={draft} onChange={(v) => setDraft((d) => ({ ...d, ...v }))} known={known}
        onKnow={(p) => setKnown((k) => ({ ...k, [p.id]: { id: p.id, name: p.name, unit: p.unit } }))} laborRates={props.laborRates} carrierUnit={draft.unit} />
      <div className="row">
        <button onClick={save}>{t.save}</button>
        <button className="secondary" onClick={() => setEditing(null)}>{en.nav.close}</button>
      </div>
    </div>
  );

  return (
    <div>
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
      {editing === null && <button className="secondary" onClick={() => open(null)}>{t.newMapping}</button>}
      {editing === "__new__" && editor}
      {rows.length === 0 ? <p className="muted">{t.settingsEmpty}</p> : (
        <table className="lines">
          <thead><tr><th>{t.xactDescription}</th><th>{t.cols.unit}</th><th>{t.mapTitle}</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => editing === r.matchKey ? (
              <tr key={r.matchKey}><td colSpan={4}>{editor}</td></tr>
            ) : (
              <tr key={r.matchKey}>
                <td>{r.description}</td><td>{r.unit ?? ""}</td><td className="small-text">{describe(r)}</td>
                <td><button className="link" onClick={() => open(r)}>{t.edit}</button> <button className="link" onClick={() => remove(r)}>{t.delete}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
