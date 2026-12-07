"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { en } from "@/i18n/en.ts";
import type { CostView, TradeCosts } from "@/lib/costs/logic.ts";
import { COST_KINDS, SUPPLIERS, type CostKind, type CostRow, type Supplier } from "@/lib/costs/types.ts";
import type { Division } from "@/lib/rules.ts";
import { PartsEditor, emptyPart, money, partsBody, toCents, type PartDraft } from "@/app/cost-parts.tsx";

type Row = Omit<CostRow, "createdAt"> & { createdAt: string };
const pct = (bps: number) => `${(bps / 100).toFixed(1)}%`;
const errText = (code?: string) => en.costs.errors[code ?? ""] ?? en.costs.errors.generic;

export function CostsClient(props: {
  jobId: string; divisions: Division[]; rights: CostView["rights"]; trades: TradeCosts[]; totals: CostView["totals"]; costs: Row[] | null;
}) {
  const { trades, totals, costs, rights } = props;
  return (
    <>
      <p className="muted">{en.costs.help} {en.costs.entered}</p>
      {!rights.canSeeDetail && <p className="muted">{en.costs.totalsOnly}</p>}
      <table className="data costs-table">
        <thead><tr><th>{en.costs.table.trade}</th><th className="num">{en.costs.table.planned}</th><th className="num">{en.costs.table.actual}</th><th className="num">{en.costs.table.difference}</th></tr></thead>
        <tbody>
          {trades.map((t) => (
            <tr key={t.division}>
              <td>{en.costs.divisions[t.division]}
                <div className="muted small-text">{COST_KINDS.filter((k) => t.byKind[k]).map((k) => `${en.costs.kinds[k]} ${money(t.byKind[k]!)}`).join(" · ")}</div>
              </td>
              <td className="num">{money(t.planned.totalCents)}</td>
              <td className="num">{money(t.actualCents)}</td>
              <td className={`num${t.varianceCents > 0 ? " over" : ""}`}>{t.varianceCents > 0 ? "+" : ""}{money(t.varianceCents)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><th>{en.costs.jobTotal}</th><th className="num">{money(totals.plannedCents)}</th><th className="num">{money(totals.actualCents)}</th><th className="num">{totals.varianceCents > 0 ? "+" : ""}{money(totals.varianceCents)}</th></tr>
        </tfoot>
      </table>
      <dl className="cost-summary">
        <dt>{en.costs.contract}</dt><dd>{totals.contractCents === null ? en.costs.noContract : money(totals.contractCents)}</dd>
        {totals.plannedMarginBps !== null && <><dt>{en.costs.plannedMargin}</dt><dd>{pct(totals.plannedMarginBps)}</dd></>}
        {totals.actualMarginBps !== null && <><dt>{en.costs.realMargin}</dt><dd><strong>{pct(totals.actualMarginBps)}</strong></dd></>}
      </dl>
      {costs && <Receipts jobId={props.jobId} costs={costs} canManage={rights.canManage} />}
      {rights.canAdd && <AddCost jobId={props.jobId} divisions={props.divisions} />}
    </>
  );
}

function Receipts({ costs, canManage }: { jobId: string; costs: Row[]; canManage: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState<{ receiptId: string; mode: "move" | "void" } | null>(null);
  const [parts, setParts] = useState<PartDraft[]>([emptyPart()]);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const totalOf = (id: string) => costs.filter((c) => c.receiptId === id && c.status === "applied").reduce((n, c) => n + c.totalCents, 0);

  async function send(receiptId: string, body: object) {
    const res = await fetch(`/api/receipts/${receiptId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const out = (await res.json().catch(() => ({}))) as { error?: string; billFlagged?: boolean };
    if (!res.ok) return setMessage({ kind: "error", text: errText(res.status === 429 ? "rate_limited" : out.error) });
    setMessage({ kind: "ok", text: out.billFlagged ? en.costs.manage.billFlagged : en.receipts.closed });
    setEditing(null);
    router.refresh();
  }

  if (costs.length === 0) return <section><h2>{en.costs.receiptsTitle}</h2><p className="muted">{en.costs.noReceipts}</p></section>;
  return (
    <section>
      <h2>{en.costs.receiptsTitle}</h2>
      {message && <p className={message.kind === "error" ? "error" : "muted"} role="status">{message.text}</p>}
      <table className="data">
        <thead><tr><th>{en.costs.receipt.supplier}</th><th>{en.costs.receipt.invoice}</th><th>{en.costs.receipt.date}</th><th>{en.costs.table.trade}</th><th>{en.costs.receipt.kind}</th><th className="num">{en.costs.receipt.total}</th><th>{en.costs.receipt.by}</th><th /></tr></thead>
        <tbody>
          {costs.map((c) => (
            <tr key={c.id} className={c.status === "void" ? "voided" : undefined}>
              <td>{c.receipt.supplierName}</td>
              <td>{c.receipt.invoiceNumber}{c.receipt.hasFile && <> · <a href={`/api/receipts/${c.receiptId}/file`} target="_blank" rel="noopener">{en.costs.openFile}</a></>}
                {c.receipt.billStatus && c.status === "applied" && <div className="muted small-text">{en.costs.bill[c.receipt.billStatus]}</div>}
              </td>
              <td>{c.receipt.invoiceDate ?? ""}</td>
              <td>{en.costs.divisions[c.division]}</td>
              <td>{en.costs.kinds[c.kind]}</td>
              <td className="num">{money(c.totalCents)}</td>
              <td>{c.status === "void" ? en.costs.voided(c.voidReason) : c.appliedByName ?? en.costs.byAgent}</td>
              <td>{canManage && c.status === "applied" && (
                <>
                  <button type="button" className="link-button" onClick={() => { setEditing({ receiptId: c.receiptId, mode: "move" }); setParts([emptyPart(c.kind)]); }}>{en.costs.manage.move}</button>{" "}
                  <button type="button" className="link-button" onClick={() => { setEditing({ receiptId: c.receiptId, mode: "void" }); setReason(""); }}>{en.costs.manage.void}</button>
                </>
              )}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {editing?.mode === "move" && (
        <div className="panel">
          <PartsEditor parts={parts} onChange={setParts} totalCents={totalOf(editing.receiptId)} />
          <button type="button" onClick={() => { const p = partsBody(parts, totalOf(editing.receiptId)); if (!p) return setMessage({ kind: "error", text: errText("invalid_body") }); void send(editing.receiptId, { action: "reallocate", parts: p }); }}>{en.costs.manage.save}</button>{" "}
          <button type="button" className="secondary" onClick={() => setEditing(null)}>{en.costs.manage.cancel}</button>
        </div>
      )}
      {editing?.mode === "void" && (
        <div className="panel">
          <label>{en.costs.manage.voidReason} <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={400} /></label>{" "}
          <button type="button" onClick={() => void send(editing.receiptId, { action: "void_applied", reason })}>{en.costs.manage.confirmVoid}</button>{" "}
          <button type="button" className="secondary" onClick={() => setEditing(null)}>{en.costs.manage.cancel}</button>
        </div>
      )}
    </section>
  );
}

function AddCost({ jobId, divisions }: { jobId: string; divisions: Division[] }) {
  const router = useRouter();
  const t = en.costs.add;
  const [supplier, setSupplier] = useState<Supplier>("pruett");
  const [supplierName, setSupplierName] = useState(en.costs.suppliers.pruett);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [poNumber, setPoNumber] = useState("");
  const [division, setDivision] = useState<Division>(divisions[0]);
  const [kind, setKind] = useState<CostKind>("material");
  const [subtotal, setSubtotal] = useState("");
  const [tax, setTax] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const totalCents = (toCents(subtotal) || 0) + (toCents(tax) || 0);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setMessage(null);
    const fd = new FormData();
    fd.set("data", JSON.stringify({
      division, kind,
      fields: {
        supplier, supplierName, invoiceNumber, invoiceDate: invoiceDate || null, poNumber: poNumber || null, jobReference: null, shipTo: null,
        customerName: null, subtotalCents: toCents(subtotal) || 0, taxCents: toCents(tax) || 0, totalCents, kindHint: kind,
      },
    }));
    if (file) fd.set("file", file);
    const res = await fetch(`/api/jobs/${jobId}/costs`, { method: "POST", body: fd });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!res.ok) return setMessage({ kind: "error", text: errText(res.status === 429 ? "rate_limited" : body.error) });
    setMessage({ kind: "ok", text: t.saved });
    setInvoiceNumber(""); setInvoiceDate(""); setPoNumber(""); setSubtotal(""); setTax(""); setFile(null); setFileKey((k) => k + 1);
    router.refresh();
  }

  return (
    <section className="panel">
      <h2>{t.title}</h2>
      <form onSubmit={submit} className="stack">
        <label>{t.supplier}{" "}
          <select value={supplier} onChange={(e) => { const s = e.target.value as Supplier; setSupplier(s); if (s !== "other") setSupplierName(en.costs.suppliers[s]); }}>
            {SUPPLIERS.map((s) => <option key={s} value={s}>{en.costs.suppliers[s]}</option>)}
          </select>
        </label>
        {supplier === "other" && <label>{t.supplierName} <input value={supplierName} onChange={(e) => setSupplierName(e.target.value)} required maxLength={120} /></label>}
        <label>{t.invoiceNumber} <input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} required maxLength={60} /></label>
        <label>{t.invoiceDate} <input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} /></label>
        <label>{t.poNumber} <input value={poNumber} onChange={(e) => setPoNumber(e.target.value)} maxLength={60} /></label>
        <label>{t.trade}{" "}
          <select value={division} onChange={(e) => setDivision(e.target.value as Division)}>
            {divisions.map((d) => <option key={d} value={d}>{en.costs.divisions[d]}</option>)}
          </select>
        </label>
        <label>{t.kind}{" "}
          <select value={kind} onChange={(e) => setKind(e.target.value as CostKind)}>
            {COST_KINDS.map((k) => <option key={k} value={k}>{en.costs.kinds[k]}</option>)}
          </select>
        </label>
        <label>{t.subtotal} <input inputMode="decimal" value={subtotal} onChange={(e) => setSubtotal(e.target.value)} required /></label>
        <label>{t.tax} <input inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} /></label>
        <p>{en.costs.receipt.total}: <strong>{money(totalCents)}</strong></p>
        <label>{t.file} <input key={fileKey} type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
        <button type="submit" disabled={busy}>{t.save}</button>
        {message && <p className={message.kind === "error" ? "error" : "muted"} role="status">{message.text}</p>}
      </form>
    </section>
  );
}
