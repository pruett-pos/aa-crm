"use client";

import type { SearchResult } from "@/lib/catalog/search.ts";
import type { LaborRate } from "@/lib/xactimate/store.ts";
import type { MappingItem } from "@/lib/xactimate/types.ts";
import { en } from "@/i18n/en.ts";
import { ProductPicker } from "./product-picker.tsx";

export type MappingValue = { items: MappingItem[]; noCost: boolean };
export type KnownProduct = { id: string; name: string; unit: string };

const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
/** "12.50" -> 1250; null when it is not a clean amount. */
export function dollarsToCents(s: string): number | null {
  const t = s.trim().replace(/^\$/, "");
  if (!/^((\d{1,3}(,\d{3})+)|\d+)(\.\d{1,2})?$/.test(t)) return null;
  const [w, f = ""] = t.replace(/,/g, "").split(".");
  return Number(w) * 100 + Number(f.padEnd(2, "0"));
}

/** What one Xactimate line costs A&A: catalog materials and/or sub labor items (from the templates), or nothing. */
export function MappingEditor(props: {
  value: MappingValue;
  onChange: (v: MappingValue) => void;
  known: Record<string, KnownProduct>;
  onKnow: (p: SearchResult) => void;
  laborRates: LaborRate[];
  carrierUnit?: string | null;
}) {
  const { value, onChange, known, laborRates } = props;
  const t = en.xactimate;
  const setItem = (i: number, patch: Partial<MappingItem>) =>
    onChange({ ...value, items: value.items.map((it, idx) => (idx === i ? ({ ...it, ...patch } as MappingItem) : it)) });
  const remove = (i: number) => onChange({ ...value, items: value.items.filter((_, idx) => idx !== i) });
  return (
    <div>
      <label className="check small-text">
        <input type="checkbox" checked={value.noCost} onChange={(e) => onChange({ items: e.target.checked ? [] : value.items, noCost: e.target.checked })} />
        {" "}{t.noCost}
      </label>
      {!value.noCost && value.items.map((it, i) => (
        <div className="map-item" key={i}>
          {it.kind === "material" ? (
            <ProductPicker
              selectedLabel={known[it.productId] ? `${known[it.productId].name} (${known[it.productId].unit})` : ""}
              onPick={(p) => { props.onKnow(p); setItem(i, { productId: p.id }); }} />
          ) : (
            <>
              <select aria-label={t.laborPick} value={laborRates.findIndex((r) => r.description === it.description && r.unit === it.unit && r.unitCostCents === it.unitCostCents)}
                onChange={(e) => { const r = laborRates[Number(e.target.value)]; if (r) setItem(i, { description: r.description, unit: r.unit, unitCostCents: r.unitCostCents }); }}>
                <option value={-1}>{it.description || t.laborPick}</option>
                {laborRates.map((r, idx) => <option key={idx} value={idx}>{r.description} · {money(r.unitCostCents)}/{r.unit}</option>)}
              </select>
              <label className="small-text">{t.laborRate}{" "}
                <input className="factor" inputMode="decimal" defaultValue={(it.unitCostCents / 100).toFixed(2)} key={`${it.description}|${it.unitCostCents}`}
                  onBlur={(e) => { const c = dollarsToCents(e.target.value); if (c !== null) setItem(i, { unitCostCents: c }); }} />
                /{it.unit}
              </label>
            </>
          )}
          <label className="small-text">{t.factor}{props.carrierUnit ? ` (${props.carrierUnit})` : ""}{" "}
            <input className="factor" inputMode="decimal" value={String(it.factor)}
              onChange={(e) => { const n = Number(e.target.value); setItem(i, { factor: Number.isFinite(n) ? n : 0 }); }} />
          </label>
          <button type="button" className="link small-text" onClick={() => remove(i)}>{t.remove}</button>
        </div>
      ))}
      {!value.noCost && (
        <div className="row">
          <button type="button" className="secondary small" onClick={() => onChange({ ...value, items: [...value.items, { kind: "material", productId: "", factor: 1 }] })}>{t.addMaterial}</button>
          <button type="button" className="secondary small" onClick={() => onChange({ ...value, items: [...value.items, { kind: "labor", description: "", unit: "sq", unitCostCents: 0, factor: 1 }] })}>{t.addLabor}</button>
        </div>
      )}
    </div>
  );
}
