"use client";
// Picks where a receipt goes: one job and trade, or a split over several. Used by the Costs tab (move, split) and the
// receipts review queue (apply, split). Jobs are found through the global search (/api/search).
import { useState } from "react";
import { en } from "@/i18n/en.ts";
import { COST_KINDS, type CostKind } from "@/lib/costs/types.ts";
import type { Division } from "@/lib/rules.ts";

export type PickedJob = { jobId: string; jobNumber: number; divisions: Division[]; label: string };
export type PartDraft = { job: PickedJob | null; division: Division | ""; kind: CostKind; amount: string };

export const toCents = (s: string) => Math.round(Number(s.replace(/[$,\s]/g, "")) * 100);
export const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

export function JobPicker(props: { value: PickedJob | null; onChange: (j: PickedJob | null) => void; label: string }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<PickedJob[]>([]);
  async function search(text: string) {
    setQ(text);
    if (text.trim().length < 2) return setHits([]);
    const res = await fetch(`/api/search?q=${encodeURIComponent(text)}`);
    const body = (await res.json().catch(() => ({}))) as { hits?: { jobId: string; jobNumber: number; divisions: Division[]; address: string; customerName: string | null }[] };
    setHits((body.hits ?? []).slice(0, 6).map((h) => ({ jobId: h.jobId, jobNumber: h.jobNumber, divisions: h.divisions, label: `Job ${h.jobNumber}: ${h.customerName ?? ""} · ${h.address}` })));
  }
  if (props.value) {
    return (
      <span>
        <strong>{props.value.label}</strong>{" "}
        <button type="button" className="link-button" onClick={() => props.onChange(null)}>{en.receipts.changeJob}</button>
      </span>
    );
  }
  return (
    <span className="job-picker">
      <input aria-label={props.label} placeholder={en.receipts.searchJobs} value={q} onChange={(e) => void search(e.target.value)} />
      {hits.length > 0 && (
        <ul className="picker-hits">
          {hits.map((h) => (
            <li key={h.jobId}><button type="button" className="link-button" onClick={() => { props.onChange(h); setHits([]); setQ(""); }}>{h.label}</button></li>
          ))}
        </ul>
      )}
    </span>
  );
}

export const emptyPart = (kind: CostKind = "material", job: PickedJob | null = null, amount = ""): PartDraft => ({
  job, division: job && job.divisions.length === 1 ? job.divisions[0] : "", kind, amount,
});

/** Editable list of parts. With one part, its amount is the receipt total and is not shown. */
export function PartsEditor(props: { parts: PartDraft[]; onChange: (p: PartDraft[]) => void; totalCents: number }) {
  const { parts, onChange, totalCents } = props;
  const set = (i: number, p: Partial<PartDraft>) => onChange(parts.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const split = parts.length > 1;
  const sum = parts.reduce((n, p) => n + (toCents(p.amount) || 0), 0);
  return (
    <div className="parts">
      {parts.map((p, i) => (
        <div key={i} className="part-row">
          <JobPicker label={en.receipts.job} value={p.job} onChange={(job) => set(i, { job, division: job && job.divisions.length === 1 ? job.divisions[0] : "" })} />
          <label>{en.costs.add.trade}{" "}
            <select value={p.division} onChange={(e) => set(i, { division: e.target.value as Division })}>
              <option value="">-</option>
              {(p.job?.divisions ?? []).map((d) => <option key={d} value={d}>{en.costs.divisions[d]}</option>)}
            </select>
          </label>
          <label>{en.costs.add.kind}{" "}
            <select value={p.kind} onChange={(e) => set(i, { kind: e.target.value as CostKind })}>
              {COST_KINDS.map((k) => <option key={k} value={k}>{en.costs.kinds[k]}</option>)}
            </select>
          </label>
          {split && <label>{en.receipts.amount}{" "}<input inputMode="decimal" value={p.amount} onChange={(e) => set(i, { amount: e.target.value })} size={9} /></label>}
          {split && <button type="button" className="link-button" onClick={() => onChange(parts.filter((_, j) => j !== i))}>{en.receipts.removePart}</button>}
        </div>
      ))}
      <button type="button" className="secondary" onClick={() => onChange(split ? [...parts, emptyPart()] : [{ ...parts[0], amount: (totalCents / 100).toFixed(2) }, emptyPart(parts[0].kind)])}>
        {en.receipts.addPart}
      </button>
      {split && <p className={sum === totalCents ? "muted" : "error"}>{en.receipts.splitSum(money(sum), money(totalCents))}</p>}
    </div>
  );
}

/** The parts as the API wants them, or null if something is missing. */
export function partsBody(parts: PartDraft[], totalCents: number) {
  if (parts.some((p) => !p.job || !p.division)) return null;
  return parts.map((p) => ({ jobId: p.job!.jobId, division: p.division as Division, kind: p.kind, totalCents: parts.length === 1 ? totalCents : toCents(p.amount) }));
}
