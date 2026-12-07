"use client";
// One receipt in the review queue: the file beside the fields read from it, the agent's suggestions, and the buttons.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { en } from "@/i18n/en.ts";
import { SUPPLIERS, type ReceiptFields, type ReceiptRow, type Supplier } from "@/lib/costs/types.ts";
import type { Division } from "@/lib/rules.ts";
import { PartsEditor, emptyPart, money, partsBody, toCents, type PartDraft, type PickedJob } from "../cost-parts.tsx";

const errText = (code?: string) => en.costs.errors[code ?? ""] ?? en.costs.errors.generic;
const dollars = (c: number) => (c / 100).toFixed(2);
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

type FieldDraft = Omit<ReceiptFields, "subtotalCents" | "taxCents" | "totalCents"> & { subtotal: string; tax: string; total: string };
const toDraft = (r: ReceiptFields): FieldDraft => {
  const { subtotalCents, taxCents, totalCents, ...rest } = r;
  return { ...rest, subtotal: dollars(subtotalCents), tax: dollars(taxCents), total: dollars(totalCents) };
};
const fromDraft = (d: FieldDraft): ReceiptFields => {
  const { subtotal, tax, total, ...rest } = d;
  const blank = (s: string | null) => (s && s.trim() ? s.trim() : null);
  return {
    ...rest, poNumber: blank(rest.poNumber), jobReference: blank(rest.jobReference), shipTo: blank(rest.shipTo), customerName: blank(rest.customerName),
    invoiceDate: blank(rest.invoiceDate), subtotalCents: toCents(subtotal), taxCents: toCents(tax), totalCents: toCents(total),
  };
};

async function pickedJob(jobId: string, jobNumber: number): Promise<PickedJob | null> {
  const res = await fetch(`/api/search?q=${encodeURIComponent(String(jobNumber))}`);
  const body = (await res.json().catch(() => ({}))) as { hits?: { jobId: string; jobNumber: number; divisions: Division[]; address: string; customerName: string | null }[] };
  const h = (body.hits ?? []).find((x) => x.jobId === jobId);
  return h ? { jobId: h.jobId, jobNumber: h.jobNumber, divisions: h.divisions, label: `Job ${h.jobNumber}: ${h.customerName ?? ""} · ${h.address}` } : null;
}

export function ReceiptCard({ receipt: r, daysWaiting, overdue }: { receipt: ReceiptRow; daysWaiting: number; overdue: boolean }) {
  const router = useRouter();
  const [f, setF] = useState<FieldDraft>(toDraft(r));
  const [parts, setParts] = useState<PartDraft[]>([emptyPart(r.kindHint ?? "material")]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (p: Partial<FieldDraft>) => setF({ ...f, ...p });
  const totalCents = toCents(f.total) || 0;

  async function send(body: object, done: string) {
    setBusy(true); setMsg(null);
    const res = await fetch(`/api/receipts/${r.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const out = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    setBusy(false);
    if (!res.ok) return setMsg({ ok: false, text: out.error === "duplicate_invoice" && out.message ? out.message : errText(out.error) });
    setMsg({ ok: true, text: done });
    router.refresh();
  }
  function apply() {
    const p = partsBody(parts, totalCents);
    if (!p) return setMsg({ ok: false, text: errText("invalid_body") });
    void send({ action: "apply", fields: fromDraft(f), parts: p }, en.receipts.applied);
  }
  async function useSuggestion(jobId: string, jobNumber: number) {
    const job = await pickedJob(jobId, jobNumber);
    if (job) setParts([{ ...emptyPart(parts[0].kind, job) }]);
  }

  const fileUrl = `/api/receipts/${r.id}/file`;
  return (
    <section id={`receipt-${r.id}`} className={overdue ? "panel receipt-card flagged" : "panel receipt-card"}>
      <h2>{r.supplierName} {r.invoiceNumber} · {money(r.totalCents)}</h2>
      <p className="muted">
        {en.receipts.waitingDays(daysWaiting)} · {en.receipts.trade(r.suggestedDivision ? en.costs.divisions[r.suggestedDivision] : null)}
      </p>
      {r.matchReason && <p><strong>{en.receipts.reason}:</strong> {r.matchReason}</p>}
      <div className="receipt-review">
        <div className="receipt-file">
          {!r.hasFile ? <p className="muted">{en.receipts.noFile}</p>
            : r.fileMime === "application/pdf" ? <iframe src={fileUrl} title={`${r.supplierName} ${r.invoiceNumber}`} />
            // eslint-disable-next-line @next/next/no-img-element
            : <img src={fileUrl} alt={`${r.supplierName} ${r.invoiceNumber}`} />}
          {r.hasFile && <p><a href={fileUrl} target="_blank" rel="noopener">{en.costs.openFile}</a></p>}
        </div>
        <div className="receipt-fields">
          <h3>{en.receipts.fields}</h3>
          <div className="form-grid">
            <label>{en.costs.add.supplier}
              <select value={f.supplier} onChange={(e) => set({ supplier: e.target.value as Supplier })}>
                {SUPPLIERS.map((s) => <option key={s} value={s}>{en.costs.suppliers[s]}</option>)}
              </select>
            </label>
            <label>{en.costs.add.supplierName}<input value={f.supplierName} onChange={(e) => set({ supplierName: e.target.value })} /></label>
            <label>{en.costs.add.invoiceNumber}<input value={f.invoiceNumber} onChange={(e) => set({ invoiceNumber: e.target.value })} /></label>
            <label>{en.costs.add.invoiceDate}<input type="date" value={f.invoiceDate ?? ""} onChange={(e) => set({ invoiceDate: e.target.value || null })} /></label>
            <label>{en.costs.add.poNumber}<input value={f.poNumber ?? ""} onChange={(e) => set({ poNumber: e.target.value })} /></label>
            <label>{en.costs.add.subtotal}<input inputMode="decimal" value={f.subtotal} onChange={(e) => set({ subtotal: e.target.value })} /></label>
            <label>{en.costs.add.tax}<input inputMode="decimal" value={f.tax} onChange={(e) => set({ tax: e.target.value })} /></label>
            <label>{en.costs.add.total}<input inputMode="decimal" value={f.total} onChange={(e) => set({ total: e.target.value })} /></label>
          </div>
          {(r.shipTo || r.customerName || r.jobReference) && (
            <p className="muted small-text">{[r.customerName, r.shipTo, r.jobReference].filter(Boolean).join(" · ")}</p>
          )}

          <h3>{en.receipts.suggestions}</h3>
          {r.suggestions.length === 0 ? <p className="muted">{en.receipts.noSuggestions}</p> : (
            <ul className="suggestions">
              {r.suggestions.slice(0, 3).map((s) => (
                <li key={s.jobId}>
                  <strong>{s.label}</strong> <span className="muted">{en.receipts.confidence(s.score)}</span>
                  <br /><span className="small-text">{en.receipts.why}: {s.why.join("; ")}</span>{" "}
                  <button type="button" className="link-button" onClick={() => void useSuggestion(s.jobId, s.jobNumber)}>{en.receipts.useSuggestion}</button>
                </li>
              ))}
            </ul>
          )}

          <h3>{en.receipts.job}</h3>
          <PartsEditor parts={parts} onChange={setParts} totalCents={totalCents} />
          <div className="actions">
            <button type="button" disabled={busy} onClick={apply}>{en.receipts.apply}</button>
          </div>
          <label>{en.receipts.note}<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={400} /></label>
          <div className="actions">
            <button type="button" className="secondary" disabled={busy} onClick={() => void send({ action: "not_a_job_cost", note: note || null }, en.receipts.closed)}>{en.receipts.notAJobCost}</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => void send({ action: "void", note: note || null }, en.receipts.closed)}>{en.receipts.void}</button>
          </div>
          {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
        </div>
      </div>
    </section>
  );
}

/** Admin only: run one pass over the billing inbox now (at most 10 emails). */
export function CheckNow({ off, lastRun }: { off: string | null; lastRun: { at: string; status: string } | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function run() {
    setBusy(true); setMsg(null);
    const res = await fetch("/api/receipts/check", { method: "POST" });
    const out = (await res.json().catch(() => ({}))) as { error?: string; reason?: string; counts?: Parameters<typeof en.receipts.checked>[0] };
    setBusy(false);
    if (res.ok && out.counts) { setMsg({ ok: true, text: en.receipts.checked(out.counts) }); router.refresh(); return; }
    setMsg({ ok: false, text: out.error === "agent_off" ? en.receipts.agentOff(out.reason ?? "") : out.error === "agent_running" ? en.receipts.agentRunning : errText(out.error) });
  }
  return (
    <div className="panel">
      <p className="muted">{lastRun ? en.receipts.lastRun(when(lastRun.at), lastRun.status) : en.receipts.neverRun}</p>
      {off && <p className="muted">{en.receipts.agentOff(off)}</p>}
      <button type="button" disabled={busy || !!off} onClick={() => void run()}>{busy ? en.receipts.checking : en.receipts.checkNow}</button>
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
    </div>
  );
}
