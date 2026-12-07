"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { en } from "@/i18n/en.ts";
import { can, type Role } from "@/lib/auth/roles.ts";
import { computeScope } from "@/lib/scopes/service.ts";
import type { ScopeView } from "@/lib/scopes/service.ts";
import type { CatalogItem } from "@/lib/scopes/load.ts";
import type { FamilyEntry } from "@/lib/scopes/types.ts";
import { TIERS, type LineKind, type ScopeItemInput, type Tier } from "@/lib/scopes/types.ts";
import { Stepper } from "./stepper.tsx";
import { CarrierScopeView } from "./carrier-scope-view.tsx";
import { ProductPicker } from "@/app/components/product-picker.tsx";
import { DIVISIONS } from "@/lib/leads/types.ts";
import { SCOPE_DEFAULT_TARGET_MARGIN_BPS, commissionRateBps, type Division } from "@/lib/rules.ts";
import { autoQuantity, planRefresh, type AutoSpec, type DraftLine, type RefreshChange } from "@/lib/estimating/templates.ts";
import type { FillResult, PackageFillResult } from "@/lib/estimating/scope-auto.ts";
import type { Measurements } from "@/lib/measurements/types.ts";

/**
 * One line as typed. `auto`: the line came from a template and its quantity is worked out from the measurements;
 * `manual`: the estimator typed over that quantity (kept when measurements change). `site`: "enter on site" (no default).
 */
type Line = {
  kind: LineKind; productId: string; familyId: string; description: string; quantity: string; unitCost: string; color: string; unit: string;
  auto: AutoSpec | null; manual: boolean; site: boolean;
};
type Draft = { title: string; targetPct: string; lines: Line[] };

const money = (cents: number) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const pct = (bps: number) => `${(bps / 100).toFixed(1)}%`;
const tradeName = (d: string) => (en.leads.divisionNames as Record<string, string>)[d] ?? d;
const keyOf = (division: string, tier: Tier) => `${division}:${tier}`;

function draftFrom(view: ScopeView | undefined, tier: Tier): Draft {
  if (!view) return { title: en.scope.tiers[tier], targetPct: String(SCOPE_DEFAULT_TARGET_MARGIN_BPS / 100), lines: [] };
  return {
    title: view.title,
    targetPct: String((view.targetMarginBps ?? SCOPE_DEFAULT_TARGET_MARGIN_BPS) / 100),
    lines: view.items.map((i) => ({
      kind: i.kind, productId: i.productId ?? "", familyId: i.familyId ?? "", description: i.kind === "material" ? "" : i.description,
      quantity: String(i.quantity), unitCost: i.kind === "material" ? "" : ((i.unitCostCents ?? 0) / 100).toFixed(2),
      color: i.color ?? "", unit: i.kind === "material" ? "" : i.unit ?? "",
      auto: i.auto ?? null, manual: i.manual === true, site: false,
    })),
  };
}

/** A line from "Start from template" as the builder holds it. A blank quantity stays blank. */
function lineFromTemplate(i: DraftLine): Line {
  return {
    kind: i.kind, productId: i.productId ?? "", familyId: i.familyId ?? "", description: i.kind === "material" ? "" : i.description ?? "",
    quantity: i.quantity === null ? "" : String(i.quantity), unitCost: i.kind === "material" ? "" : ((i.unitCostCents ?? 0) / 100).toFixed(2),
    color: "", unit: i.kind === "material" ? "" : i.unit ?? "", auto: i.auto, manual: false, site: i.status === "enter_on_site",
  };
}

/**
 * Put a template's lines into a trade's drafts (one per tier it fills). `replace`: those tiers' lines are swapped for the
 * template's; otherwise they are added after what is there. Used by "Start from template" and "Start from package".
 */
function fillDrafts(
  ds: Record<string, Draft>, saved: Record<string, ScopeView>, division: string, r: FillResult, replace: boolean,
): Record<string, Draft> {
  const next = { ...ds };
  for (const t of r.tiers) {
    const k = keyOf(division, t.tier);
    const cur = next[k] ?? draftFrom(saved[k], t.tier);
    const fresh = t.items.map(lineFromTemplate);
    const title = (cur.lines.length === 0 || replace) && r.template.tiered ? t.title : cur.title;
    next[k] = { ...cur, title, lines: replace ? fresh : [...cur.lines, ...fresh] };
  }
  return next;
}

function toInput(d: Draft): { targetMarginBps: number; items: ScopeItemInput[] } {
  return {
    targetMarginBps: Math.round(parseFloat(d.targetPct) * 100),
    items: d.lines.map((l) => ({
      kind: l.kind,
      // A family line never carries a color: the color SKU is picked after signing.
      ...(l.kind === "material" && !l.familyId && l.color.trim() ? { color: l.color.trim() } : {}),
      ...(l.kind === "material"
        ? (l.familyId ? { familyId: l.familyId } : { productId: l.productId })
        : { description: l.description, unitCostCents: Math.round(parseFloat(l.unitCost || "0") * 100), ...(l.unit.trim() ? { unit: l.unit.trim() } : {}) }),
      quantity: parseFloat(l.quantity),
      ...(l.auto ? { auto: l.auto, manual: l.manual } : {}),
    })),
  };
}

export function ScopeBuilder(props: {
  jobId: string; canEdit: boolean; role: Role; products: CatalogItem[];
  /** Product families this job's scopes use (any color). New ones come from product search. */
  families: FamilyEntry[];
  initial: ScopeView[]; commissionOwnTruck: boolean | null;
  /** The trades on this job, in order. */
  divisions: string[];
  /** The package chosen for each trade (null if none yet). */
  chosen: Record<string, Tier | null>;
  locked: boolean;
  /** Squares (with the default waste) from the saved roof measurement; pre-fills new roofing material lines. */
  defaultSquares: number | null;
  /** The job's newest Hover or typed-in measurements (from the measurement store only), or null. */
  latest: Measurements | null;
}) {
  const { jobId, canEdit, role, products, commissionOwnTruck, divisions, chosen, locked, defaultSquares, latest } = props;
  const tt = en.templates;
  const tp = en.templates.fromPackage;
  const router = useRouter();
  const showMargin = can(role, "seeScopeMargin");

  const [activeTrade, setActiveTrade] = useState<string>(divisions[0] ?? "");
  const division = (divisions.includes(activeTrade) ? activeTrade : divisions[0]) as Division;
  const [tier, setTier] = useState<Tier>("good");
  const key = keyOf(division, tier);
  const selectedTier = chosen[division] ?? null;

  // Saved views come from the server; drafts are what the estimator is typing (one per trade and tier).
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  // Products the preview can price: the ones this job already uses, plus every product picked from search.
  const [known, setKnown] = useState<Record<string, CatalogItem>>(() => Object.fromEntries(products.map((p) => [p.id, p])));
  const knownList = useMemo(() => Object.values(known), [known]);
  const [knownFamilies, setKnownFamilies] = useState<Record<string, FamilyEntry>>(() => Object.fromEntries(props.families.map((f) => [f.id, f])));
  const familyList = useMemo(() => Object.values(knownFamilies), [knownFamilies]);
  const [savedMap, setSavedMap] = useState<Record<string, ScopeView>>(() =>
    Object.fromEntries(props.initial.map((s) => [keyOf(s.division, s.tier), s])));
  const saved = savedMap[key];
  // An imported Xactimate estimate is shown read-only; it changes only by importing a revised estimate.
  const carrier = saved?.pricing === "carrier";
  const draft = drafts[key] ?? draftFrom(saved, tier);

  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [selectFailed, setSelectFailed] = useState(false);
  const [tradeError, setTradeError] = useState<string | null>(null);
  const [newTrade, setNewTrade] = useState("");

  const update = (patch: Partial<Draft>) => {
    setStatus("idle");
    setDrafts((d) => ({ ...d, [key]: { ...(d[key] ?? draftFrom(saved, tier)), ...patch } }));
  };
  const setLine = (i: number, patch: Partial<Line>) =>
    update({ lines: draft.lines.map((l, idx) => (idx === i ? { ...l, ...patch } : l)) });
  const addLine = (kind: LineKind) =>
    update({ lines: [...draft.lines, {
      kind, productId: "", familyId: "", description: "", unitCost: "", color: "", unit: "", auto: null, manual: false, site: false,
      quantity: kind === "material" && division === "roofing" && defaultSquares !== null && !draft.lines.some((l) => l.kind === "material") ? String(defaultSquares) : "1",
    }] });

  // Live preview uses the same pricing code as the server. The server recomputes on save.
  const preview = useMemo(() => {
    if (!canEdit) return null;
    try {
      return computeScope(
        { division, tier, title: draft.title || "x", ...toInput(draft) },
        knownList.map((p) => ({ ...p, sku: "" })), [division], familyList,
      );
    } catch {
      return null;
    }
  }, [canEdit, draft, tier, division, knownList, familyList]);

  const [saveError, setSaveError] = useState<string | null>(null);
  /** Save one package (by key). Returns whether it worked. */
  async function saveKey(k: string): Promise<boolean> {
    const [dv, tierOf] = k.split(":");
    const t = tierOf as Tier;
    const d = drafts[k] ?? draftFrom(savedMap[k], t);
    const res = await fetch(`/api/jobs/${jobId}/scopes/${dv}/${t}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: d.title, ...toInput(d) }),
    }).catch(() => null);
    if (!res?.ok) {
      const out = ((await res?.json().catch(() => ({}))) ?? {}) as { message?: string };
      setSaveError(out.message ?? null);
      return false;
    }
    const view = (await res.json()) as ScopeView;
    setSavedMap((m) => ({ ...m, [k]: view }));
    setDrafts((ds) => { const { [k]: _gone, ...rest } = ds; void _gone; return rest; });
    return true;
  }
  async function save() {
    setStatus("saving");
    setSaveError(null);
    if (!(await saveKey(key))) return setStatus("failed");
    setStatus("saved");
    router.refresh(); // saving a chosen package voids that trade's choice and any unsigned contract
  }
  const unsavedKeys = Object.keys(drafts).filter((k) => k.startsWith(`${division}:`));
  const hasBlank = (d: Draft) => d.lines.some((l) => l.quantity.trim() === "");
  async function saveAll() {
    setStatus("saving");
    setSaveError(null);
    for (const k of unsavedKeys) if (!(await saveKey(k))) return setStatus("failed");
    setStatus("saved");
    router.refresh();
  }

  // ---------- Templates ----------
  const [tmplMsg, setTmplMsg] = useState<{ ok: boolean; text: string; left?: string[] } | null>(null);
  function addFromTemplate(r: FillResult) {
    setKnown((k) => ({ ...k, ...Object.fromEntries(r.products.map((p) => [p.id, p])) }));
    setKnownFamilies((k) => ({ ...k, ...Object.fromEntries(r.families.map((f) => [f.id, f])) }));
    setDrafts((ds) => fillDrafts(ds, savedMap, division, r, false));
    if (r.tiers.length > 0 && !r.tiers.some((t) => t.tier === tier)) setTier(r.tiers[0].tier);
    setStatus("idle");
    const n = r.tiers.reduce((s, t) => s + t.items.length, 0);
    setTmplMsg({
      ok: true,
      text: [tt.added(n, r.template.name), r.measurements ? "" : tt.noMeasurements].filter(Boolean).join(" "),
      left: r.leftOut.map((l) => `${en.scope.tiers[l.tier]}: ${l.label} (${tt.leftReason[l.reason] ?? l.reason})`),
    });
  }
  // ---------- Packages: every trade at once ----------
  const [pkgOut, setPkgOut] = useState<PackageFillResult | null>(null);
  /** A trade has lines if a saved package or an unsaved draft for it has any. */
  const tradeHasLines = (d: string) =>
    Object.values(savedMap).some((v) => v.division === d && v.items.length > 0) ||
    Object.entries(drafts).some(([k, v]) => k.startsWith(`${d}:`) && v.lines.length > 0);
  function addFromPackage(out: PackageFillResult) {
    const filled = out.trades.filter((x) => x.action === "filled" && x.result);
    setKnown((k) => ({ ...k, ...Object.fromEntries(filled.flatMap((x) => x.result!.products.map((p) => [p.id, p]))) }));
    setKnownFamilies((k) => ({ ...k, ...Object.fromEntries(filled.flatMap((x) => x.result!.families.map((f) => [f.id, f]))) }));
    setDrafts((ds) => filled.reduce((acc, x) => fillDrafts(acc, savedMap, x.division, x.result!, x.replace), ds));
    const here = filled.find((x) => x.division === division) ?? filled[0];
    if (here) {
      setActiveTrade(here.division);
      const tiers = here.result!.tiers.map((x) => x.tier);
      if (tiers.length > 0 && !tiers.includes(tier)) setTier(tiers[0]);
    }
    setStatus("idle");
    setTmplMsg(null);
    setPkgOut(out);
    if (out.addedDivisions.length > 0) router.refresh(); // the new trades' tabs
  }
  const pkgKeys = pkgOut
    ? Object.keys(drafts).filter((k) => pkgOut.trades.some((x) => x.action === "filled" && k.startsWith(`${x.division}:`)))
    : [];
  async function savePackageTrades() {
    setStatus("saving");
    setSaveError(null);
    for (const k of pkgKeys) if (!(await saveKey(k))) return setStatus("failed");
    setStatus("saved");
    setPkgOut(null);
    router.refresh();
  }

  async function saveAsMine() {
    const name = window.prompt(tt.saveAsMineName, tradeName(division));
    if (!name?.trim()) return;
    const res = await fetch(`/api/jobs/${jobId}/scopes/${division}/save-template`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: name.trim() }),
    }).catch(() => null);
    const out = ((await res?.json().catch(() => ({}))) ?? {}) as { error?: string; message?: string; template?: { name: string } };
    setTmplMsg(res?.ok ? { ok: true, text: tt.savedAsMine(out.template?.name ?? name) } : { ok: false, text: out.error === "invalid_template" && out.message ? out.message : tt.errors[out.error ?? ""] ?? tt.errors.generic });
  }

  // ---------- Measurements changed since automatic quantities were worked out ----------
  const pending = useMemo(() => {
    if (!latest) return 0;
    return Object.values(savedMap).reduce((n, v) => n + planRefresh(v.items, latest).changes.filter((c) => c.kind !== "missing").length, 0);
  }, [savedMap, latest]);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshOut, setRefreshOut] = useState<{ ok: boolean; lines: string[] } | null>(null);
  async function refreshQuantities() {
    setRefreshing(true);
    setRefreshOut(null);
    const res = await fetch(`/api/jobs/${jobId}/scopes/refresh-quantities`, { method: "POST" }).catch(() => null);
    const out = ((await res?.json().catch(() => ({}))) ?? {}) as { error?: string; message?: string; changes?: (RefreshChange & { division: string; tier: Tier })[] };
    if (!res?.ok) {
      setRefreshing(false);
      return setRefreshOut({ ok: false, lines: [out.message && out.error === "invalid_template" ? out.message : tt.errors[out.error ?? ""] ?? tt.errors.generic] });
    }
    const where = (c: { division: string; tier: Tier }) => `${tradeName(c.division)} ${en.scope.tiers[c.tier]}`;
    const lines = (out.changes ?? []).map((c) => `${where(c)} · ${c.kind === "changed" ? tt.changeLine(c.label, String(c.from), String(c.to)) : c.kind === "removed" ? tt.removedLine(c.label) : tt.missingLine(c.label)}`);
    const fresh = await fetch(`/api/jobs/${jobId}/scopes`).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { scopes?: ScopeView[] } | null;
    if (fresh?.scopes) setSavedMap(Object.fromEntries(fresh.scopes.map((v) => [keyOf(v.division, v.tier), v])));
    setRefreshing(false);
    setRefreshOut({ ok: true, lines: lines.length ? lines : [tt.upToDate] });
    router.refresh();
  }

  async function selectThis() {
    setSelectFailed(false);
    const res = await fetch(`/api/jobs/${jobId}/scopes/${division}/${tier}/select`, { method: "POST" });
    if (!res.ok) return setSelectFailed(true);
    router.refresh();
  }

  async function changeTrade(action: "add" | "remove", target: string) {
    setTradeError(null);
    const res = await fetch(`/api/jobs/${jobId}/divisions`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, division: target }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      const errs = en.scope.tradeErrors as Record<string, string>;
      return setTradeError(errs[body.error ?? ""] ?? en.scope.tradeErrors.generic);
    }
    if (action === "add") { setNewTrade(""); setActiveTrade(target); }
    router.refresh();
  }

  const shown = preview ?? (saved && showMargin ? {
    saleCents: saved.saleCents, costCents: saved.costCents ?? 0, marginBps: saved.marginBps ?? 0,
  } : null);
  const rate = shown && commissionOwnTruck !== null ? commissionRateBps(shown.marginBps, commissionOwnTruck) : null;
  const lowMargin = shown && shown.saleCents > 0 && shown.marginBps < 4000;
  const addable = DIVISIONS.filter((d) => !divisions.includes(d));

  return (
    <div className="field-work">
      {divisions.length > 1 && <p className="muted small-text">{en.scope.tradesHelp}</p>}

      {/* One tab per trade on the job. */}
      <div className="tabs" role="tablist" aria-label="Trades">
        {divisions.map((d) => (
          <button key={d} role="tab" aria-selected={d === division} className={d === division ? "tab on" : "tab"}
            onClick={() => { setActiveTrade(d); setStatus("idle"); setSelectFailed(false); }}>
            {tradeName(d)}{chosen[d] && <span className="tick" title={en.scope.tradeChosenTitle}> ✓</span>}
          </button>
        ))}
      </div>

      {canEdit && !locked && (
        <div className="row">
          <select aria-label={en.scope.addTrade} value={newTrade} onChange={(e) => setNewTrade(e.target.value)}>
            <option value="">{en.scope.addTrade}</option>
            {addable.map((d) => <option key={d} value={d}>{tradeName(d)}</option>)}
          </select>
          <button className="secondary small" disabled={!newTrade} onClick={() => changeTrade("add", newTrade)}>{en.scope.addTradeButton}</button>
          {divisions.length > 1 && (
            <button className="secondary small" onClick={() => { if (window.confirm(en.scope.removeTradeConfirm(tradeName(division)))) changeTrade("remove", division); }}>
              {en.scope.removeTrade}
            </button>
          )}
          {tradeError && <span className="error">{tradeError}</span>}
        </div>
      )}

      <div className="tabs" role="tablist" aria-label="Packages">
        {TIERS.map((t) => (
          <button key={t} role="tab" aria-selected={t === tier} className={t === tier ? "tab on" : "tab"}
            onClick={() => { setTier(t); setStatus("idle"); setSelectFailed(false); }}>
            {en.scope.tiers[t]}{t === selectedTier && <span className="tick" title={en.contract.selected}> ✓</span>}
          </button>
        ))}
      </div>

      {carrier && saved ? (
        <>
          <CarrierScopeView scope={saved} />
          {canEdit && !locked && (
            <div className="row">
              {selectedTier !== tier && <button className="secondary" onClick={selectThis}>{en.contract.selectPackage}</button>}
              {selectedTier === tier && <span className="badge">{en.contract.selected}</span>}
              {selectFailed && <span className="error">{en.contract.selectFailed}</span>}
            </div>
          )}
          {canEdit && locked && <p className="muted">{en.contract.locked}</p>}
        </>
      ) : (<>
      {!canEdit && <p className="muted">{en.scope.readOnly}</p>}
      {!canEdit && !saved && <p className="muted">{en.scope.noScopeYet}</p>}

      {canEdit && !locked && pending > 0 && (
        <div className="panel warn-panel" role="status">
          <p className="warn">{tt.stale(pending)}</p>
          <button type="button" className="secondary small" disabled={refreshing || Object.keys(drafts).length > 0} onClick={refreshQuantities}>{refreshing ? tt.updating : tt.update}</button>
          {Object.keys(drafts).length > 0 && <span className="muted small-text"> {tt.saveFirst}</span>}
        </div>
      )}
      {refreshOut && (
        <div className={refreshOut.ok ? "ok" : "error"} role="status">
          {refreshOut.ok && <p>{tt.updated}</p>}
          <ul className="list small-text">{refreshOut.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
        </div>
      )}

      {canEdit && !locked && (
        <div className="row picker-row">
          <TemplatePicker jobId={jobId} division={division} tier={tier} onAdd={addFromTemplate} />
          <PackagePicker jobId={jobId} tier={tier} divisions={divisions} hasLines={tradeHasLines} onApply={addFromPackage} />
        </div>
      )}
      {pkgOut && (
        <div className="ok" role="status">
          <p><strong>{tp.summaryTitle(pkgOut.package.name)}</strong></p>
          <ul className="list small-text">
            {pkgOut.summary.map((s) => {
              const trade = pkgOut.trades.find((x) => x.division === s.division)!;
              const notes = [
                ...s.leftOut.map((l) => `${en.scope.tiers[l.tier]}: ${l.label} (${tt.leftReason[l.reason] ?? l.reason})`),
                ...(s.needsMeasurement > 0 ? [tp.needsMeasurement(s.needsMeasurement)] : []),
                ...(s.enterOnSite > 0 ? [tp.enterOnSite(s.enterOnSite)] : []),
                ...(s.carrierKept.length > 0 ? [tp.carrierKept(s.carrierKept.map((t) => en.scope.tiers[t]).join(", "))] : []),
              ];
              return (
                <li key={s.division}>
                  {s.action === "skipped" ? tp.skipped(tradeName(s.division)) : tp.filled(tradeName(s.division), s.linesAdded, trade.templateName)}
                  {trade.replace && ` ${tp.replaced}`}{s.added && ` · ${tp.addedTrade}`}
                  {notes.length > 0 && <ul className="list">{notes.map((n, i) => <li key={i} className="muted">{n}</li>)}</ul>}
                </li>
              );
            })}
          </ul>
          {pkgOut.trades.some((x) => x.action === "filled" && x.result && !x.result.measurements) && <p className="muted small-text">{tt.noMeasurements}</p>}
          <p className="muted small-text">{tp.reviewSave}</p>
          <div className="row">
            <button type="button" disabled={status === "saving" || pkgKeys.length === 0 || pkgKeys.some((k) => hasBlank(drafts[k]))} onClick={savePackageTrades}>{tp.saveAll}</button>
            <button type="button" className="secondary" onClick={() => setPkgOut(null)}>{tp.dismiss}</button>
          </div>
        </div>
      )}
      {tmplMsg && (
        <div className={tmplMsg.ok ? "ok" : "error"} role="status">
          <p>{tmplMsg.text}</p>
          {tmplMsg.left && tmplMsg.left.length > 0 && (<><p className="muted small-text">{tt.leftOut(tmplMsg.left.length)}</p><ul className="list small-text">{tmplMsg.left.map((l, i) => <li key={i}>{l}</li>)}</ul></>)}
        </div>
      )}

      {canEdit ? (
        <>
          <div className="grid2">
            <div>
              <label htmlFor="title">{en.scope.scopeTitle}</label>
              <input id="title" value={draft.title} onChange={(e) => update({ title: e.target.value })} />
            </div>
            <div>
              <label htmlFor="target">{en.scope.targetMargin}</label>
              <input id="target" inputMode="decimal" value={draft.targetPct} onChange={(e) => update({ targetPct: e.target.value })} />
            </div>
          </div>

          <table className="lines">
            <thead>
              <tr><th>{en.scope.kindLabels.material}</th><th>{en.production.colColor}</th><th>{en.scope.quantity}</th><th>{en.scope.unitCost}</th><th>{en.scope.unitPrice}</th><th /></tr>
            </thead>
            <tbody>
              {draft.lines.map((l, i) => {
                const computed = preview?.items[i];
                return (
                  <tr key={i}>
                    <td>
                      {l.kind === "material" ? (
                        <ProductPicker label={en.scope.product} allowInactive={role === "admin"} families
                          selectedLabel={l.familyId
                            ? (knownFamilies[l.familyId] ? `${knownFamilies[l.familyId].name} (${knownFamilies[l.familyId].unit}) · ${en.productSearch.anyColor}` : "")
                            : known[l.productId] ? `${known[l.productId].name} (${known[l.productId].unit})` : ""}
                          onPick={(p) => {
                            if (p.kind === "family") {
                              setKnownFamilies((k) => ({ ...k, [p.id]: { id: p.id, name: p.name, unit: p.unit, costCents: p.costCents ?? null, usable: true, specialOrder: p.specialOrder, members: [] } }));
                              setLine(i, { familyId: p.id, productId: "", color: "" });
                              return;
                            }
                            setKnown((k) => ({ ...k, [p.id]: { id: p.id, name: p.name, unit: p.unit, specialOrder: p.specialOrder, retailCents: p.retailCents, costCents: p.costCents ?? null, active: p.active } }));
                            setLine(i, { productId: p.id, familyId: "" });
                          }} />
                      ) : (
                        <input aria-label={en.scope.description} placeholder={en.scope.kindLabels[l.kind]} value={l.description}
                          onChange={(e) => setLine(i, { description: e.target.value })} />
                      )}
                    </td>
                    <td>
                      {l.kind === "material" && l.familyId && <span className="muted small-text">{en.scope.colorAfterSigning}</span>}
                      {l.kind === "material" && !l.familyId && (
                        <input aria-label={en.production.colColor} placeholder={en.production.colorPlaceholder} maxLength={60}
                          value={l.color} onChange={(e) => setLine(i, { color: e.target.value })} />
                      )}
                    </td>
                    <td>
                      <Stepper label={en.scope.quantity} value={l.quantity} step={l.unit === "sq" || l.kind === "material" ? 0.5 : 1} onChange={(v) => setLine(i, { quantity: v, manual: l.auto ? true : l.manual })} />
                      <QtyNote line={l} latest={latest} unit={l.kind === "material" ? (l.familyId ? knownFamilies[l.familyId]?.unit : known[l.productId]?.unit) ?? null : l.unit || null}
                        onReset={(q) => setLine(i, { quantity: String(q), manual: false })} />
                      {l.kind !== "material" && (
                        <input aria-label={en.scope.unitLabel} placeholder="ea" maxLength={8} size={4} value={l.unit} onChange={(e) => setLine(i, { unit: e.target.value })} />
                      )}
                    </td>
                    <td>
                      {l.kind === "material" ? <span className="muted">{computed ? money(computed.unitCostCents) : "-"}</span> : (
                        <input aria-label={en.scope.unitCost} inputMode="decimal" value={l.unitCost} onChange={(e) => setLine(i, { unitCost: e.target.value })} />
                      )}
                    </td>
                    <td>{computed ? money(computed.unitPriceCents) : "-"}</td>
                    <td><button className="secondary small" onClick={() => update({ lines: draft.lines.filter((_, idx) => idx !== i) })}>{en.scope.remove}</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="row">
            <button className="secondary small" onClick={() => addLine("material")}>{en.scope.addMaterial}</button>
            <button className="secondary small" onClick={() => addLine("labor")}>{en.scope.addLabor}</button>
            <button className="secondary small" onClick={() => addLine("misc")}>{en.scope.addMisc}</button>
          </div>
        </>
      ) : (
        saved && (
          <table className="lines">
            <thead><tr><th>{en.scope.description}</th><th>{en.scope.quantity}</th><th>{en.scope.unitPrice}</th></tr></thead>
            <tbody>
              {saved.items.map((i, idx) => (
                <tr key={idx}><td>{i.description}</td><td>{i.quantity}</td><td>{money(i.unitPriceCents)}</td></tr>
              ))}
            </tbody>
          </table>
        )
      )}

      {shown && (
        <div className="panel">
          <h2>{tradeName(division)}: {en.scope.totals}</h2>
          <dl>
            <div><dt>{en.scope.salePrice}</dt><dd>{money(shown.saleCents)}</dd></div>
            {showMargin && <div><dt>{en.scope.cost}</dt><dd>{money(shown.costCents)}</dd></div>}
            {showMargin && <div><dt>{en.scope.margin}</dt><dd className={lowMargin ? "warn" : ""}>{pct(shown.marginBps)}</dd></div>}
            {rate !== null && (
              <div><dt>{role === "admin" ? en.scope.commissionAdmin : en.scope.commission}</dt><dd>{pct(rate)}</dd></div>
            )}
          </dl>
          {lowMargin && showMargin && <p className="warn">{en.scope.belowTarget}</p>}
          {showMargin && <p className="muted small-text">{en.scope.marginNote}</p>}
        </div>
      )}
      {!shown && !canEdit && saved && (
        <div className="panel"><dl><div><dt>{en.scope.salePrice}</dt><dd>{money(saved.saleCents)}</dd></div></dl></div>
      )}

      {canEdit && !locked && hasBlank(draft) && <p className="warn">{tt.blanksBlockSave}</p>}
      {canEdit && !locked && (
        <div className="row">
          <button onClick={save} disabled={status === "saving" || hasBlank(draft)}>{status === "saving" ? en.scope.saving : en.scope.save}</button>
          {unsavedKeys.length > 1 && (
            <button className="secondary" onClick={saveAll} disabled={status === "saving" || unsavedKeys.some((k) => hasBlank(drafts[k]))}>{tt.saveAll}</button>
          )}
          {Object.values(savedMap).some((v) => v.division === division && v.items.length > 0) && (
            <button className="secondary" onClick={saveAsMine}>{tt.saveAsMine}</button>
          )}
          <Link className="small-text" href="/settings/templates">{tt.manage}</Link>
          {saved && selectedTier !== tier && (
            <button className="secondary" onClick={selectThis}>{en.contract.selectPackage}</button>
          )}
          {selectedTier === tier && <span className="badge">{en.contract.selected}</span>}
          {status === "saved" && <span className="muted">{en.scope.saved}</span>}
          {status === "failed" && <span className="error">{saveError ?? en.scope.saveFailed}</span>}
          {selectFailed && <span className="error">{en.contract.selectFailed}</span>}
        </div>
      )}
      {canEdit && locked && <p className="muted">{en.contract.locked}</p>}
      </>)}
    </div>
  );
}

/** Under an automatic quantity: how it was worked out, or "Manual" with a way back, or what is missing. */
function QtyNote({ line: l, latest, unit, onReset }: { line: Line; latest: Measurements | null; unit: string | null; onReset: (q: number) => void }) {
  const tt = en.templates;
  if (l.site && l.quantity.trim() === "") return <div className="warn small-text">{tt.enterOnSite}</div>;
  if (!l.auto) return null;
  const r = autoQuantity(l.auto, latest, unit);
  if (l.manual) {
    return (
      <div className="small-text">
        <span className="badge">{tt.manual}</span>{" "}
        {r.status === "ok" && r.quantity !== null && (
          <button type="button" className="link small-text" onClick={() => onReset(r.quantity!)}>{tt.resetToAuto(String(r.quantity))}</button>
        )}
      </div>
    );
  }
  if (r.status === "needs_measurement") return <div className="warn small-text">{tt.needsMeasurement}</div>;
  const outOfDate = l.quantity.trim() !== "" && (r.status === "not_needed" || (r.status === "ok" && Number(l.quantity) !== r.quantity));
  return <div className="muted small-text">{tt.auto}: {r.explain}{outOfDate ? ` · ${tt.outOfDate}` : ""}</div>;
}

type TemplateRow = { id: string; name: string; ownerId: string | null; tiered: boolean };

/** "Start from template": the templates for this trade, searchable by name. Adding appends lines; nothing is saved yet. */
function TemplatePicker({ jobId, division, tier, onAdd }: { jobId: string; division: string; tier: Tier; onAdd: (r: FillResult) => void }) {
  const tt = en.templates;
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<TemplateRow[] | null>(null);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setList(null); setPick("");
    let live = true;
    fetch(`/api/templates?division=${encodeURIComponent(division)}`).then((r) => (r.ok ? r.json() : { templates: [] }))
      .then((b: { templates: TemplateRow[] }) => { if (live) setList(b.templates); }).catch(() => live && setList([]));
    return () => { live = false; };
  }, [open, division]);

  const shown = (list ?? []).filter((x) => x.name.toLowerCase().includes(q.trim().toLowerCase()));
  async function add() {
    if (!pick) return;
    setBusy(true); setErr(null);
    const res = await fetch(`/api/jobs/${jobId}/scopes/from-template`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ templateId: pick, division, tier }),
    }).catch(() => null);
    const out = ((await res?.json().catch(() => ({}))) ?? {}) as FillResult & { error?: string };
    setBusy(false);
    if (!res?.ok) return setErr(tt.errors[res?.status === 429 ? "rate_limited" : out.error ?? ""] ?? tt.errors.generic);
    onAdd(out);
    setOpen(false);
  }

  if (!open) return <p><button type="button" className="secondary" onClick={() => setOpen(true)}>{tt.start}</button></p>;
  return (
    <section className="panel">
      <h2>{tt.start}</h2>
      <p className="muted small-text">{tt.startHelp}</p>
      <input type="search" aria-label={tt.search} placeholder={tt.search} value={q} onChange={(e) => setQ(e.target.value)} />
      {list === null && <p className="muted">{en.productSearch.searching}</p>}
      {list !== null && shown.length === 0 && <p className="muted">{tt.noneForTrade}</p>}
      <ul className="list" role="radiogroup" aria-label={tt.start}>
        {shown.map((x) => (
          <li key={x.id}>
            <label className="check">
              <input type="radio" name="tmpl" checked={pick === x.id} onChange={() => setPick(x.id)} /> {x.name}
              <span className="muted small-text"> · {x.ownerId ? tt.mine : tt.company}{x.tiered ? " · G/B/B" : ""}</span>
            </label>
          </li>
        ))}
      </ul>
      {err && <p className="error">{err}</p>}
      <div className="row">
        <button type="button" disabled={!pick || busy} onClick={add}>{busy ? tt.adding : tt.add}</button>
        <button type="button" className="secondary" onClick={() => setOpen(false)}>{tt.cancel}</button>
      </div>
    </section>
  );
}

type PackageRow = { id: string; name: string; ownerId: string | null; items: { division: string; templateName: string; tiered: boolean }[] };

/**
 * "Start from package": pick a package, see every trade it will fill, answer for trades that already have lines (replace or
 * skip) and for trades not on the job (add or leave out), then fill them all. Nothing is saved yet.
 */
function PackagePicker({ jobId, tier, divisions, hasLines, onApply }: {
  jobId: string; tier: Tier; divisions: string[]; hasLines: (division: string) => boolean; onApply: (r: PackageFillResult) => void;
}) {
  const tt = en.templates;
  const tp = en.templates.fromPackage;
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<PackageRow[] | null>(null);
  const [pick, setPick] = useState("");
  const [choices, setChoices] = useState<Record<string, "replace" | "skip">>({});
  const [addTrades, setAddTrades] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setList(null); setPick(""); setChoices({}); setAddTrades({}); setErr(null);
    let live = true;
    fetch("/api/template-packages").then((r) => (r.ok ? r.json() : { packages: [] }))
      .then((b: { packages: PackageRow[] }) => { if (live) setList(b.packages); }).catch(() => live && setList([]));
    return () => { live = false; };
  }, [open]);

  const chosen = (list ?? []).find((x) => x.id === pick) ?? null;
  const onJob = (d: string) => divisions.includes(d);
  const needsChoice = (chosen?.items ?? []).filter((i) => onJob(i.division) && hasLines(i.division)).map((i) => i.division);
  const ready = !!chosen && needsChoice.every((d) => choices[d]);

  async function apply() {
    if (!chosen) return;
    setBusy(true); setErr(null);
    const sendChoices: Record<string, "replace" | "skip"> = {};
    const addDivisions: string[] = [];
    for (const i of chosen.items) {
      if (!onJob(i.division)) {
        if (addTrades[i.division]) addDivisions.push(i.division); else sendChoices[i.division] = "skip";
      } else if (choices[i.division]) sendChoices[i.division] = choices[i.division];
    }
    const res = await fetch(`/api/jobs/${jobId}/scopes/from-package`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ packageId: chosen.id, tier, choices: sendChoices, addDivisions }),
    }).catch(() => null);
    const out = ((await res?.json().catch(() => ({}))) ?? {}) as PackageFillResult & { error?: string; message?: string };
    setBusy(false);
    if (!res?.ok) {
      const code = res?.status === 429 ? "rate_limited" : out.error ?? "";
      return setErr((code === "cannot_add_trade" && out.message) || tp.errors[code] || tt.errors[code] || tt.errors.generic);
    }
    onApply(out);
    setOpen(false);
  }

  if (!open) return <p><button type="button" className="secondary" onClick={() => setOpen(true)}>{tp.start}</button></p>;
  return (
    <section className="panel">
      <h2>{tp.start}</h2>
      <p className="muted small-text">{tp.help}</p>
      {list === null && <p className="muted">{en.productSearch.searching}</p>}
      {list !== null && list.length === 0 && <p className="muted">{tp.none}</p>}
      <ul className="list" role="radiogroup" aria-label={tp.start}>
        {(list ?? []).map((x) => (
          <li key={x.id}>
            <label className="check">
              <input type="radio" name="pkg" checked={pick === x.id} onChange={() => { setPick(x.id); setChoices({}); setAddTrades({}); }} /> {x.name}
              <span className="muted small-text"> · {x.ownerId ? tt.mine : tt.company} · {x.items.map((i) => tradeName(i.division)).join(" · ")}</span>
            </label>
          </li>
        ))}
      </ul>
      {chosen && (
        <>
          <p><strong>{tp.fills}</strong></p>
          <ul className="list">
            {chosen.items.map((i) => (
              <li key={i.division}>
                <strong>{tradeName(i.division)}</strong> <span className="muted small-text">· {i.templateName}{i.tiered ? " · G/B/B" : ""}</span>
                {!onJob(i.division) && (
                  <div>
                    <label className="check">
                      <input type="checkbox" checked={!!addTrades[i.division]} onChange={(e) => setAddTrades({ ...addTrades, [i.division]: e.target.checked })} />{" "}
                      {tp.notOnJob(tradeName(i.division))}
                    </label>
                  </div>
                )}
                {onJob(i.division) && hasLines(i.division) && (
                  <div className="warn" role="group" aria-label={`${tradeName(i.division)}: ${tp.hasLines}`}>
                    {tp.hasLines}{" "}
                    <label className="check"><input type="radio" name={`ch-${i.division}`} checked={choices[i.division] === "replace"} onChange={() => setChoices({ ...choices, [i.division]: "replace" })} /> {tp.replace}</label>{" "}
                    <label className="check"><input type="radio" name={`ch-${i.division}`} checked={choices[i.division] === "skip"} onChange={() => setChoices({ ...choices, [i.division]: "skip" })} /> {tp.skip}</label>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {needsChoice.length > 0 && <p className="muted small-text">{tp.replaceHelp}</p>}
          {needsChoice.length > 0 && !ready && <p className="muted small-text">{tp.chooseAll}</p>}
        </>
      )}
      {err && <p className="error">{err}</p>}
      <div className="row">
        <button type="button" disabled={!ready || busy} onClick={apply}>{busy ? tp.applying : tp.apply}</button>
        <button type="button" className="secondary" onClick={() => setOpen(false)}>{tt.cancel}</button>
      </div>
    </section>
  );
}
