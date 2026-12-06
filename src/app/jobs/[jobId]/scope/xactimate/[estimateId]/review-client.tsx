"use client";

import { useRouter } from "next/navigation";
import { Fragment, useMemo, useState } from "react";
import { en } from "@/i18n/en.ts";
import { grossMarginBps, lineExtensionCents, type Division, type XactimateSummary } from "@/lib/rules.ts";
import type { SearchResult } from "@/lib/catalog/search.ts";
import type { Product } from "@/lib/scopes/types.ts";
import { checkEstimate } from "@/lib/xactimate/checks.ts";
import { costItemsFor, matchKey } from "@/lib/xactimate/mapping.ts";
import { diffEstimates } from "@/lib/xactimate/diff.ts";
import type { ReviewData } from "@/lib/xactimate/service.ts";
import { MappingEditor, dollarsToCents, type MappingValue } from "@/app/components/xactimate-mapping-editor.tsx";

const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const plain = (c: number | null) => (c === null ? "" : (c / 100).toFixed(2));
const pct = (bps: number) => `${(bps / 100).toFixed(1)}%`;
const MONEY_COLS = ["unitPriceCents", "taxCents", "opCents", "rcvCents", "depreciationCents", "acvCents"] as const;
type MoneyCol = (typeof MONEY_COLS)[number];
const SUMMARY_KEYS: (keyof XactimateSummary)[] = [
  "lineItemTotalCents", "materialTaxCents", "overheadCents", "profitCents", "rcvCents", "depreciationCents", "acvCents", "deductibleCents", "netClaimCents",
];

type EditLine = {
  lineNo: number | null; section: string; description: string; note: string;
  quantity: string; unit: string; problems: { message: string }[];
} & Record<MoneyCol, string>;

const toQty = (s: string): number | null => (/^\d+(\.\d{1,2})?$/.test(s.trim().replace(/,/g, "")) ? Number(s.trim().replace(/,/g, "")) : null);
const tradeLabel = (d: string) => d.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export function ReviewClient({ jobId, data }: { jobId: string; data: ReviewData }) {
  const t = en.xactimate;
  const router = useRouter();
  const est = data.estimate;
  const readOnly = est.status !== "draft";

  const [name, setName] = useState(est.estimateName ?? "");
  const [claim, setClaim] = useState(est.claimNumber ?? "");
  const [lines, setLines] = useState<EditLine[]>(() => est.lines.map((l) => ({
    lineNo: l.lineNo, section: l.section, description: l.description, note: l.note ?? "", quantity: l.quantity === null ? "" : String(l.quantity),
    unit: l.unit ?? "", problems: l.problems,
    ...Object.fromEntries(MONEY_COLS.map((c) => [c, plain(l[c])])) as Record<MoneyCol, string>,
  })));
  const [summary, setSummary] = useState<Record<keyof XactimateSummary, string>>(() =>
    Object.fromEntries(SUMMARY_KEYS.map((k) => [k, plain(est.summary[k])])) as Record<keyof XactimateSummary, string>);
  const [maps, setMaps] = useState<Record<string, MappingValue>>(() => {
    const out: Record<string, MappingValue> = {};
    data.suggestions.forEach((s) => { if (!out[s.matchKey]) out[s.matchKey] = s.mapping ? { items: s.mapping.items, noCost: s.mapping.noCost } : { items: [], noCost: false }; });
    return out;
  });
  const [trades, setTrades] = useState<Record<string, Division>>(() => Object.fromEntries(data.sections.map((s) => [s.matchKey, s.division])));
  const [known, setKnown] = useState<Record<string, Product>>(() => Object.fromEntries(data.products.map((p) => [p.id, p])));
  const [ack, setAck] = useState(false);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Numbers as typed -> numbers (null when blank or not a clean amount; those cells are highlighted).
  const numeric = useMemo(() => lines.map((l) => ({
    quantity: toQty(l.quantity), unit: l.unit.trim() || null,
    ...Object.fromEntries(MONEY_COLS.map((c) => [c, dollarsToCents(l[c])])) as Record<MoneyCol, number | null>,
  })), [lines]);
  const summaryNum = useMemo(() => Object.fromEntries(SUMMARY_KEYS.map((k) => [k, dollarsToCents(summary[k])])) as unknown as XactimateSummary, [summary]);
  const check = useMemo(() => checkEstimate(numeric, summaryNum), [numeric, summaryNum]);
  const mismatchByLine = new Map(check.lineMismatches.map((m) => [m.index, m.mismatches]));

  const keys = lines.map((l) => matchKey(l.description));
  const productMap = useMemo(() => new Map(Object.values(known).map((p) => [p.id, p])), [known]);
  const mapProblem = (v: MappingValue | undefined) => !v || (!v.noCost && (v.items.length === 0 || v.items.some((i) => (i.kind === "material" ? !productMap.has(i.productId) : !i.description.trim()) || !(i.factor > 0))));

  const preview = useMemo(() => {
    let revenue = 0, cost = 0, ok = true;
    numeric.forEach((n, i) => {
      if (n.quantity === null || n.unitPriceCents === null || n.taxCents === null || n.opCents === null) { ok = false; return; }
      revenue += lineExtensionCents(n.quantity, n.unitPriceCents) + n.taxCents + n.opCents;
      const m = maps[keys[i]];
      if (mapProblem(m)) { ok = false; return; }
      try { cost += costItemsFor({ quantity: n.quantity }, m, productMap).reduce((s, it) => s + Math.round(it.quantity * it.unitCostCents), 0); } catch { ok = false; }
    });
    return ok ? { revenue, cost, margin: grossMarginBps(revenue, cost) } : null;
  }, [numeric, maps, productMap]);

  // What changed since the last applied estimate, from the lines as fixed here (only once every line is readable).
  const diff = useMemo(() => {
    if (!data.previousLines || check.unreadableLines.length) return null;
    return diffEstimates(data.previousLines, lines.map((l, i) => ({
      section: l.section, description: l.description, quantity: numeric[i].quantity!, unit: l.unit, unitPriceCents: numeric[i].unitPriceCents!, rcvCents: numeric[i].rcvCents!,
    })));
  }, [data.previousLines, lines, numeric, check.unreadableLines.length]);
  const unmapped = [...new Set(keys)].filter((k) => mapProblem(maps[k]));
  const hasMismatch = check.lineMismatches.length > 0 || check.summaryMismatches.length > 0;
  const replacingNow = data.replacesHandBuilt.filter((d) => Object.values(trades).includes(d));
  const canApply = !readOnly && !busy && check.unreadableLines.length === 0 && check.missingSummary.length === 0 && unmapped.length === 0
    && name.trim() !== "" && (!hasMismatch || ack) && (replacingNow.length === 0 || replace || data.contractSigned);

  const setLine = (i: number, patch: Partial<EditLine>) => setLines((ls) => ls.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const know = (p: SearchResult) => setKnown((k) => ({ ...k, [p.id]: { id: p.id, sku: p.sku, name: p.name, unit: p.unit, retailCents: p.retailCents, specialOrder: p.specialOrder, costCents: p.costCents ?? null, active: p.active } }));

  async function apply() {
    setBusy(true); setError(null);
    const body = {
      estimateName: name, claimNumber: claim.trim() || null, summary: summaryNum,
      lines: lines.map((l, i) => ({
        lineNo: l.lineNo, section: l.section, description: l.description, note: l.note.trim() || null,
        quantity: numeric[i].quantity, unit: l.unit.trim(), ...Object.fromEntries(MONEY_COLS.map((c) => [c, numeric[i][c]])),
      })),
      mappings: [...new Set(keys)].map((k) => ({ matchKey: k, ...maps[k] })),
      sectionTrades: Object.entries(trades).map(([matchKey, division]) => ({ matchKey, division })),
      acknowledgeMismatches: ack, replaceHandBuilt: replace,
    };
    const res = await fetch(`/api/jobs/${jobId}/xactimate/${est.id}/apply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const out = res ? await res.json().catch(() => null) as { message?: string } | null : null;
    setBusy(false);
    if (!res?.ok) { setError(out?.message ?? t.applyFailed); return; }
    router.push(`/jobs/${jobId}/scope`);
    router.refresh();
  }

  const sectionsInOrder = data.sections;
  return (
    <div className="field-work">
      {readOnly && <p className="ok">{t.alreadyApplied}</p>}
      {data.contractSigned && <p className="warn">{t.contractSigned}</p>}
      {data.claimNumberMismatch && <p className="warn" role="alert">{t.claimMismatch(data.claimNumberMismatch.job, data.claimNumberMismatch.pdf)}</p>}

      <div className="grid2">
        <div><label htmlFor="xname">{t.estimateName}</label><input id="xname" value={name} disabled={readOnly} onChange={(e) => setName(e.target.value)} className={name.trim() ? "" : "bad"} /></div>
        <div><label htmlFor="xclaim">{t.claimNumber}</label><input id="xclaim" value={claim} disabled={readOnly} onChange={(e) => setClaim(e.target.value)} /></div>
        <div><span className="muted small-text">{t.priceList}: </span><strong>{est.priceList ?? "?"}</strong></div>
      </div>
      {est.problems.length > 0 && (
        <ul className="list warn small-text">{est.problems.map((p, i) => <li key={i}>{p.message}{p.raw ? `: ${p.raw}` : ""}</li>)}</ul>
      )}

      {sectionsInOrder.map((sec) => (
        <section className="panel" key={sec.matchKey}>
          <h2>{sec.name}</h2>
          <label className="small-text">{t.sectionTrade}{" "}
            <select value={trades[sec.matchKey]} disabled={readOnly} onChange={(e) => setTrades((tr) => ({ ...tr, [sec.matchKey]: e.target.value as Division }))}>
              {data.jobDivisions.map((d) => <option key={d} value={d}>{tradeLabel(d)}</option>)}
            </select>
          </label>
          <div className="table-scroll">
            <table className="lines">
              <thead>
                <tr>
                  <th>{t.cols.no}</th><th>{t.cols.description}</th><th className="num">{t.cols.quantity}</th><th>{t.cols.unit}</th>
                  <th className="num">{t.cols.unitPrice}</th><th className="num">{t.cols.tax}</th><th className="num">{t.cols.op}</th>
                  <th className="num">{t.cols.rcv}</th><th className="num">{t.cols.depreciation}</th><th className="num">{t.cols.acv}</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => {
                  if (matchKey(l.section) !== sec.matchKey) return null;
                  const mm = mismatchByLine.get(i) ?? [];
                  const bad = (c: string) => (c === "quantity" ? numeric[i].quantity === null : c === "unit" ? !numeric[i].unit : numeric[i][c as MoneyCol] === null)
                    || mm.some((m) => (m.field === "rcv" && c === "rcvCents") || (m.field === "acv" && c === "acvCents"));
                  const cell = (c: "quantity" | "unit" | MoneyCol, cls: string) => (
                    <td className={bad(c) ? "bad" : ""}>
                      <input className={cls} aria-label={`${l.description} ${c}`} value={l[c]} disabled={readOnly} onChange={(e) => setLine(i, { [c]: e.target.value })} />
                    </td>
                  );
                  return [
                    <tr key={`l${i}`}>
                      <td>{l.lineNo ?? ""}</td>
                      <td>
                        <input className="desc" aria-label={t.cols.description} value={l.description} disabled={readOnly} onChange={(e) => setLine(i, { description: e.target.value })} />
                        {(l.note || !readOnly) && <input className="desc small-text" aria-label={t.cols.note} placeholder={t.cols.note} value={l.note} disabled={readOnly} onChange={(e) => setLine(i, { note: e.target.value })} />}
                        {l.problems.length > 0 && <div className="warn small-text">{t.unreadable}</div>}
                        {mm.map((m, k) => <div key={k} className="warn small-text">{t.lineMismatch(m.field, money(m.pdfCents), money(m.computedCents))}</div>)}
                      </td>
                      {cell("quantity", "qty")}{cell("unit", "unit")}
                      {MONEY_COLS.map((c) => <Fragment key={c}>{cell(c, "num")}</Fragment>)}
                    </tr>,
                    <tr key={`m${i}`}>
                      <td></td>
                      <td colSpan={9}>
                        <strong className="small-text">{t.mapTitle}</strong>
                        {data.suggestions[i]?.mapping && <span className="badge"> {t.remembered}</span>}
                        {readOnly ? null : (
                          <MappingEditor value={maps[keys[i]] ?? { items: [], noCost: false }} carrierUnit={l.unit}
                            onChange={(v) => setMaps((m) => ({ ...m, [keys[i]]: v }))}
                            known={Object.fromEntries(Object.values(known).map((p) => [p.id, { id: p.id, name: p.name, unit: p.unit }]))}
                            onKnow={know} laborRates={data.laborRates} />
                        )}
                        {!readOnly && mapProblem(maps[keys[i]]) && <div className="warn small-text">{t.mapRequired}</div>}
                      </td>
                    </tr>,
                  ];
                })}
              </tbody>
            </table>
          </div>
        </section>
      ))}
      {!readOnly && !data.canEditMappings && <p className="muted small-text">{t.estimatorMapNote}</p>}

      <section className={`panel${check.summaryMismatches.length || check.missingSummary.length ? " warn-panel" : ""}`}>
        <h2>{t.summaryTitle}</h2>
        <p className="muted small-text">{t.summaryHelp}</p>
        <table className="lines">
          <thead><tr><th></th><th className="num">{t.onPdf}</th></tr></thead>
          <tbody>
            {SUMMARY_KEYS.map((k) => (
              <tr key={k}>
                <td>{t.summaryFields[k]}</td>
                <td className={summaryNum[k] === null && k !== "deductibleCents" && k !== "netClaimCents" ? "bad" : ""}>
                  <input className="num" aria-label={t.summaryFields[k]} value={summary[k]} disabled={readOnly} onChange={(e) => setSummary((s) => ({ ...s, [k]: e.target.value }))} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {check.summaryMismatches.length === 0 && check.missingSummary.length === 0 && check.unreadableLines.length === 0
          ? <p className="ok">{t.allMatch}</p>
          : check.summaryMismatches.length === 0 ? <p className="warn">{t.checkNeedsLines}</p> : (
            <table className="lines">
              <thead><tr><th></th><th className="num">{t.onPdf}</th><th className="num">{t.fromLines}</th></tr></thead>
              <tbody>
                {check.summaryMismatches.map((m, i) => (
                  <tr key={i} className="warn"><td>{t.mismatchFields[m.field] ?? m.field}</td><td className="num bad">{money(m.pdfCents)}</td><td className="num">{money(m.computedCents)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        {hasMismatch && !readOnly && (
          <label className="check"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> {t.acknowledge}</label>
        )}
      </section>

      {data.previousLines && data.previousRevision !== null && (
        <section className="panel">
          <h2>{t.diffTitle(data.previousRevision)}</h2>
          {!diff && <p className="warn">{t.diffNeedsLines}</p>}
          {diff && diff.added.length + diff.removed.length + diff.changed.length === 0 && <p className="muted">{t.noChanges}</p>}
          {diff && diff.added.length > 0 && <><h3>{t.added}</h3><ul className="list">{diff.added.map((a, i) => <li key={i}>{a.section}: {a.description} · {a.quantity} {a.unit} · {money(a.rcvCents)}</li>)}</ul></>}
          {diff && diff.removed.length > 0 && <><h3>{t.removed}</h3><ul className="list">{diff.removed.map((a, i) => <li key={i}>{a.section}: {a.description} · {a.quantity} {a.unit} · {money(a.rcvCents)}</li>)}</ul></>}
          {diff && diff.changed.length > 0 && <><h3>{t.changed}</h3><ul className="list">{diff.changed.map((c, i) => <li key={i}>{c.section}: {c.description} · {c.before.quantity} → {c.after.quantity} · {money(c.before.rcvCents)} → {money(c.after.rcvCents)}</li>)}</ul></>}
          {diff && <dl><div><dt>{t.rcvDiff}</dt><dd>{diff.rcvDiffCents >= 0 ? "+" : "-"}{money(Math.abs(diff.rcvDiffCents))}</dd></div></dl>}
        </section>
      )}

      <section className="panel">
        <h2>{t.totalsTitle}</h2>
        {preview ? (
          <dl>
            <div><dt>{t.revenue}</dt><dd>{money(preview.revenue)}</dd></div>
            <div><dt>{t.cost}</dt><dd>{money(preview.cost)}</dd></div>
            <div><dt>{t.margin}</dt><dd>{pct(preview.margin)}</dd></div>
          </dl>
        ) : <p className="muted">{t.mapRequired}</p>}
      </section>

      {replacingNow.length > 0 && !data.contractSigned && !readOnly && (
        <div className="panel warn-panel">
          <p className="warn">{t.replacesHandBuilt(replacingNow.map(tradeLabel).join(", "))}</p>
          <label className="check"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> {t.confirmReplace}</label>
        </div>
      )}

      {!readOnly && (
        <div className="row">
          <button onClick={apply} disabled={!canApply}>{busy ? t.applying : t.apply}</button>
          {error && <span className="error" role="alert">{error}</span>}
        </div>
      )}
    </div>
  );
}
