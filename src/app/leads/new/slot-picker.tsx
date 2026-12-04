"use client";

import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { en } from "@/i18n/en.ts";
import type { Market } from "@/lib/leads/routing.ts";
import { MARKETS } from "@/lib/leads/types.ts";
import { COMPANY_TZ, localDate } from "@/lib/commission/periods.ts";
import { addWeeks, mondayOf, soonest, weekSlots, type Booking, type SlotChoice, type SlotEstimator } from "@/lib/leads/slots.ts";
import { ChoiceGroup } from "./choice-group.tsx";

const t = en.leads.intake;
export type SlotData = { week: string; now: string; estimators: SlotEstimator[]; booked: { estimatorId: string; at: string }[] };
export type Picked = { startsAt: string; estimatorId: string; estimatorName: string };

const timeFmt = new Intl.DateTimeFormat("en-US", { timeZone: COMPANY_TZ, hour: "numeric", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: COMPANY_TZ, weekday: "short", month: "short", day: "numeric" });
export const whenLabel = (d: Date) => `${dayFmt.format(d)}, ${timeFmt.format(d)}`;
const shortDay = (date: string) => dayFmt.format(new Date(`${date}T12:00:00Z`));

export function SlotPicker(props: {
  data: SlotData | null; loading: boolean; failed: boolean; week: string; onWeek: (w: string) => void;
  filter: Market | "all"; onFilter: (f: Market | "all") => void; preferMarket: Market | null; previousEstimatorId: string | null;
  routedEstimatorId: string | null; picked: Picked | null; onPick: (p: Picked | null) => void; invalid?: string;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const now = props.data ? new Date(props.data.now) : new Date();
  const days = useMemo(() => props.data ? weekSlots({
    week: props.week, estimators: props.data.estimators, booked: props.data.booked.map((b): Booking => ({ estimatorId: b.estimatorId, at: new Date(b.at) })),
    now, filterMarket: props.filter === "all" ? null : props.filter, preferMarket: props.preferMarket, previousEstimatorId: props.previousEstimatorId,
  }) : [], [props.data, props.week, props.filter, props.preferMarket, props.previousEstimatorId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Days that are already over just add noise; keep today and later.
  const today = localDate(now);
  const shown = days.filter((d) => d.date >= today);
  const firstOpen = shown.flatMap((d) => d.slots).find((s) => s.estimators.length > 0)?.startsAt.toISOString() ?? null;
  const stop = props.picked?.startsAt ?? cursor ?? firstOpen;
  const pickedSlot = props.picked ? shown.flatMap((d) => d.slots).find((s) => s.startsAt.toISOString() === props.picked?.startsAt) : null;

  function pick(startsAt: Date, who: SlotChoice) {
    props.onPick({ startsAt: startsAt.toISOString(), estimatorId: who.id, estimatorName: who.fullName });
  }
  // Arrow keys: left/right through the day's times, up/down to the same time on another day. Only open slots take focus.
  function onKey(e: KeyboardEvent<HTMLButtonElement>) {
    const el = e.currentTarget;
    const row = Number(el.dataset.row), col = Number(el.dataset.col);
    const find = (r: number, c: number) => grid.current?.querySelector<HTMLButtonElement>(`button[data-row="${r}"][data-col="${c}"]:not(:disabled)`) ?? null;
    let next: HTMLButtonElement | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const dir = e.key === "ArrowRight" ? 1 : -1;
      for (let c = col + dir; c >= 0 && c < 6 && !next; c += dir) next = find(row, c);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const dir = e.key === "ArrowDown" ? 1 : -1;
      for (let r = row + dir; r >= 0 && r < shown.length && !next; r += dir) next = find(r, col);
    } else return;
    e.preventDefault();
    next?.focus();
  }
  const best = soonest(shown);

  return (
    <div className="slot-picker">
      <div className="row slot-controls">
        <button type="button" className="secondary" disabled={props.week <= mondayOf(localDate(now))} onClick={() => props.onWeek(addWeeks(props.week, -1))}>{t.prevWeek}</button>
        <strong>{shown.length ? t.weekOf(shortDay(shown[0].date), shortDay(shown[shown.length - 1].date)) : ""}</strong>
        <button type="button" className="secondary" onClick={() => props.onWeek(addWeeks(props.week, 1))}>{t.nextWeek}</button>
        <button type="button" disabled={!best} onClick={() => best && pick(best.startsAt, best.estimator)}>{t.soonest}</button>
      </div>
      <ChoiceGroup<Market | "all">
        label={t.market} value={props.filter} onChange={props.onFilter}
        options={[{ value: "all", label: t.allMarkets }, ...MARKETS.map((m) => ({ value: m, label: en.leads.markets[m] }))]}
      />
      {props.loading && <p className="muted" role="status">{t.loadingSlots}</p>}
      {props.failed && <p className="error" role="alert">{t.slotsFailed}</p>}
      <div ref={grid} className="slot-grid" role="group" aria-label={t.appointment}>
        {shown.map((d, r) => (
          <div key={d.date} className="slot-day">
            <span className="slot-date">{shortDay(d.date)}</span>
            <div className="slot-row">
              {d.slots.map((s, c) => {
                const iso = s.startsAt.toISOString();
                const open = s.estimators.length > 0;
                const on = props.picked?.startsAt === iso;
                return (
                  <button
                    key={iso} type="button" data-row={r} data-col={c} disabled={!open} aria-pressed={on}
                    tabIndex={iso === stop && open ? 0 : -1} className={`slot${on ? " on" : ""}`}
                    aria-label={open ? `${whenLabel(s.startsAt)}, ${t.freeCount(s.estimators.length)}, ${s.estimators[0].fullName} first` : `${whenLabel(s.startsAt)}, ${t.noOneFree}`}
                    onFocus={() => setCursor(iso)} onKeyDown={onKey}
                    onClick={() => (on ? props.onPick(null) : pick(s.startsAt, s.estimators[0]))}
                  >
                    <span className="slot-time">{timeFmt.format(s.startsAt)}</span>
                    <span className="slot-who">{open ? s.estimators[0].fullName.split(" ")[0] : "-"}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {props.picked && pickedSlot && (
        <div className="slot-picked" role="status">
          <p><strong>{t.picked(props.picked.estimatorName, whenLabel(new Date(props.picked.startsAt)))}</strong></p>
          <ChoiceGroup<string>
            label={t.estimatorFor(whenLabel(new Date(props.picked.startsAt)))} value={props.picked.estimatorId}
            onChange={(id) => { const w = pickedSlot.estimators.find((e) => e.id === id); if (w) pick(pickedSlot.startsAt, w); }}
            options={pickedSlot.estimators.map((e) => ({
              value: e.id,
              label: <>{e.fullName}{e.tag === "previous" ? <small> · {t.tagPrevious}</small> : e.tag === "market" ? <small> · {t.tagMarket}</small> : null}</>,
            }))}
          />
          {props.routedEstimatorId && props.routedEstimatorId !== props.picked.estimatorId && <p className="muted small-text">{t.notRouted}</p>}
          <button type="button" className="secondary small" onClick={() => props.onPick(null)}>{t.clearSlot}</button>
        </div>
      )}
      {props.invalid && <p className="error field-error" id="err-slot" role="alert">{props.invalid}</p>}
    </div>
  );
}
