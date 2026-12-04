"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { en } from "@/i18n/en.ts";
import { nextPresentationStep, type PresentedTrade } from "@/lib/contracts/present.ts";
import type { Tier } from "@/lib/scopes/types.ts";

const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const tradeName = (d: string) => (en.leads.divisionNames as Record<string, string>)[d] ?? d;

export function PresentClient(props: {
  jobId: string; trades: PresentedTrade[]; hasDraft: boolean; signed: boolean;
}) {
  const router = useRouter();
  const [picked, setPicked] = useState<Record<string, Tier | null>>(
    Object.fromEntries(props.trades.map((t) => [t.division, t.selectedTier])),
  );
  const [active, setActive] = useState(props.trades[0]?.division);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState(props.hasDraft);
  const trade = props.trades.find((t) => t.division === active);

  async function choose(division: string, tier: Tier) {
    if (props.signed) return;
    setError(null);
    const before = picked[division];
    setPicked((p) => ({ ...p, [division]: tier }));
    const res = await fetch(`/api/jobs/${props.jobId}/scopes/${division}/${tier}/select`, { method: "POST" });
    if (!res.ok) {
      setPicked((p) => ({ ...p, [division]: before ?? null }));
      return setError(en.present.selectFailed);
    }
    // A new choice replaces any contract that was prepared before it; the server cancels the old draft.
    setDraft(false);
  }

  const step = nextPresentationStep({
    trades: props.trades.map((t) => ({ division: t.division, selectedTier: picked[t.division] ?? null })),
    document: props.signed ? { status: "signed" } : draft ? { status: "draft" } : null,
  });

  // Sum of the chosen options, from the same prices the server uses for the contract.
  const total = props.trades.length > 0 && props.trades.every((t) => picked[t.division])
    ? props.trades.reduce((sum, t) => sum + (t.options.find((o) => o.tier === picked[t.division])?.saleCents ?? 0), 0)
    : null;

  async function go() {
    setError(null);
    if (step.kind === "choose") return setActive(step.division);
    if (step.kind === "prepare") {
      setBusy(true);
      const res = await fetch(`/api/jobs/${props.jobId}/contract`, { method: "POST" });
      setBusy(false);
      if (!res.ok) return setError(en.present.prepareFailed);
    }
    router.push(`/jobs/${props.jobId}/contract/sign`);
  }

  return (
    <div className="present field-work">
      <div className="present-top">
        <h1>{en.present.title}</h1>
        <Link className="button secondary" href={`/jobs/${props.jobId}/scope`}>{en.present.exit}</Link>
      </div>
      {props.trades.length > 1 && (
        <div className="tabs" role="tablist" aria-label="Trades">
          {props.trades.map((t) => (
            <button key={t.division} role="tab" aria-selected={t.division === active} className={t.division === active ? "tab on" : "tab"} onClick={() => setActive(t.division)}>
              {tradeName(t.division)}{picked[t.division] && " ✓"}
            </button>
          ))}
        </div>
      )}
      {!trade || trade.options.length === 0 ? <p>{en.present.nothingToShow}</p> : (
        <div className="present-cards">
          {trade.options.map((o) => {
            const on = picked[trade.division] === o.tier;
            return (
              <button key={o.tier} type="button" aria-pressed={on} className={on ? "present-card on" : "present-card"}
                onClick={() => choose(trade.division, o.tier)} disabled={props.signed}>
                <span className="present-tier">{en.scope.tiers[o.tier]}</span>
                <span className="present-price">{money(o.saleCents)}</span>
                {o.monthlyCents !== null && <span className="present-monthly">{en.present.monthly(money(o.monthlyCents))}</span>}
                <span className="present-incl">{en.present.whatsIncluded}</span>
                <ul>
                  {o.included.map((i, idx) => <li key={idx}>{i.description}</li>)}
                </ul>
                <span className="present-pick">{on ? en.present.chosen : en.present.choose}</span>
              </button>
            );
          })}
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="present-bottom">
        {total !== null && <span className="present-total">{money(total)}</span>}
        <button className="big" onClick={go} disabled={busy || step.kind === "signed"}>
          {step.kind === "choose" ? en.present.chooseFor(tradeName(step.division))
            : step.kind === "signed" ? en.present.signed
            : busy ? en.present.preparing : en.present.sign}
        </button>
      </div>
    </div>
  );
}
