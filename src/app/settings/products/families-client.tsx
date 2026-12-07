"use client";

import { useState } from "react";
import { en } from "@/i18n/en.ts";
import { ProductPicker } from "@/app/components/product-picker.tsx";
import type { FamilySuggestion, FamilyView } from "@/lib/catalog/families.ts";

const t = en.catalog.families;
const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const errText = (code?: string, message?: string) =>
  code === "invalid_product" && message ? message : (en.catalog.errors as Record<string, string>)[code ?? ""] ?? en.catalog.errors.generic;

/** Settings > Product catalog: product families (one product in several colors). Admin only. */
export function FamiliesClient({ initial }: { initial: FamilyView[] }) {
  const [items, setItems] = useState<FamilyView[]>(initial);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [unit, setUnit] = useState("");
  const [suggestions, setSuggestions] = useState<(FamilySuggestion & { pick: string })[] | null>(null);

  async function call(url: string, method: string, body?: unknown): Promise<{ ok: boolean; out: { family?: FamilyView; suggestions?: FamilySuggestion[]; error?: string; message?: string } }> {
    setBusy(true);
    setMsg(null);
    const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).catch(() => null);
    const out = ((await res?.json().catch(() => ({}))) ?? {}) as { family?: FamilyView; suggestions?: FamilySuggestion[]; error?: string; message?: string };
    setBusy(false);
    if (!res?.ok) setMsg({ ok: false, text: errText(res?.status === 429 ? "rate_limited" : out.error, out.message) });
    return { ok: !!res?.ok, out };
  }
  const put = (f: FamilyView) => setItems((xs) => [...xs.filter((x) => x.id !== f.id), f].sort((a, b) => a.name.localeCompare(b.name)));

  async function create(n: string, u: string, productIds: string[] = []) {
    const r = await call("/api/settings/product-families", "POST", { name: n, unit: u, productIds });
    if (r.ok && r.out.family) { put(r.out.family); setMsg({ ok: true, text: t.created }); return true; }
    return false;
  }
  async function members(f: FamilyView, action: "add" | "remove", productIds: string[]) {
    const r = await call(`/api/settings/product-families/${f.id}/members`, "POST", { action, productIds });
    if (r.ok && r.out.family) put(r.out.family);
  }
  async function change(f: FamilyView, patch: { name?: string; active?: boolean }) {
    const r = await call(`/api/settings/product-families/${f.id}`, "PUT", { name: patch.name ?? f.name, unit: f.unit, active: patch.active ?? f.active });
    if (r.ok && r.out.family) { put(r.out.family); setMsg({ ok: true, text: t.saved }); }
  }
  async function suggest() {
    const r = await call("/api/settings/product-families/suggest", "GET");
    if (r.ok) setSuggestions((r.out.suggestions ?? []).map((s) => ({ ...s, pick: s.name })));
  }

  return (
    <section className="report">
      <h2>{t.title}</h2>
      <p className="muted small-text">{t.help}</p>
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}

      <div className="row">
        <input aria-label={t.name} placeholder={t.name} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        <input aria-label={t.unit} placeholder={en.catalog.unitHint} value={unit} maxLength={8} size={8} onChange={(e) => setUnit(e.target.value)} />
        <button type="button" disabled={busy || !name.trim() || !unit.trim()} onClick={async () => { if (await create(name, unit)) { setName(""); setUnit(""); } }}>{t.add}</button>
        <button type="button" className="secondary" disabled={busy} onClick={suggest}>{t.suggest}</button>
      </div>

      {suggestions && (
        <div className="panel">
          <h3>{t.suggest}</h3>
          <p className="muted small-text">{t.suggestHelp}</p>
          {suggestions.length === 0 && <p className="muted">{t.noSuggestions}</p>}
          <ul className="list">
            {suggestions.map((s, i) => (
              <li key={s.products.map((p) => p.id).join(",")}>
                <input aria-label={t.name} value={s.pick} maxLength={120} onChange={(e) => setSuggestions(suggestions.map((x, j) => (j === i ? { ...x, pick: e.target.value } : x)))} />{" "}
                <span className="muted small-text">· {s.unit} · {s.products.map((p) => `${p.color} (${p.sku})`).join(", ")}</span>{" "}
                <button type="button" className="secondary small" disabled={busy} onClick={async () => {
                  if (await create(s.pick, s.unit, s.products.map((p) => p.id))) setSuggestions(suggestions.filter((_, j) => j !== i));
                }}>{t.create}</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {items.length === 0 ? <p className="muted">{t.none}</p> : (
        <ul className="list">
          {items.map((f) => (
            <li key={f.id}>
              <strong>{f.name}</strong>{!f.active && <span className="badge"> {t.off}</span>}{" "}
              <span className="muted small-text">· {f.unit} · {t.colors(f.activeMembers, f.members.length)} · {t.price}: {f.costCents === null ? "-" : money(f.costCents)}</span>
              {f.costCents === null && <p className="warn small-text">{t.noActive}</p>}
              <ul className="list small-text">
                {f.members.map((m) => (
                  <li key={m.id}>
                    {m.name} <span className="muted">· {m.sku} · {money(m.unitCostCents)}{!m.active ? ` · ${t.inactive}` : ""}</span>{" "}
                    <button type="button" className="secondary small" disabled={busy} onClick={() => members(f, "remove", [m.id])}>{t.removeColor}</button>
                  </li>
                ))}
              </ul>
              <div className="row">
                <ProductPicker label={t.addColor} selectedLabel="" onPick={(p) => members(f, "add", [p.id])} />
                <button type="button" className="secondary small" disabled={busy} onClick={() => { const n = window.prompt(t.name, f.name); if (n?.trim()) change(f, { name: n }); }}>{t.edit}</button>
                <button type="button" className="secondary small" disabled={busy} onClick={() => change(f, { active: !f.active })}>{f.active ? t.switchOff : t.switchOn}</button>
                <button type="button" className="secondary small" disabled={busy} onClick={async () => {
                  if (!window.confirm(t.removeConfirm(f.name))) return;
                  const r = await call(`/api/settings/product-families/${f.id}`, "DELETE");
                  if (r.ok) { setItems((xs) => xs.filter((x) => x.id !== f.id)); setMsg({ ok: true, text: t.deleted }); }
                }}>{t.remove}</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
