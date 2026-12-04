"use client";

import { useRef, type KeyboardEvent, type ReactNode } from "react";

type Option<T extends string> = { value: T; label: ReactNode; hint?: ReactNode };

/** Move focus to the next/previous enabled button in a group (wrapping). */
function step(root: HTMLElement, from: HTMLElement, dir: 1 | -1): HTMLElement | null {
  const all = [...root.querySelectorAll<HTMLElement>("button:not(:disabled)")];
  const i = all.indexOf(from);
  return all.length ? all[(i + dir + all.length) % all.length] : null;
}
const ARROWS: Record<string, 1 | -1> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * One choice out of a few, as big buttons. Radio semantics for keyboards: one Tab stop for the whole group, arrow keys
 * move and pick, Space or Enter picks. Nothing is picked until the person picks it.
 */
export function ChoiceGroup<T extends string>(props: {
  label: string; options: Option<T>[]; value: T | ""; onChange: (v: T) => void; invalid?: boolean; describedBy?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const tabStop = props.value || props.options[0]?.value;
  function onKey(e: KeyboardEvent<HTMLButtonElement>, v: T) {
    const dir = ARROWS[e.key];
    if (!dir || !root.current) return;
    e.preventDefault();
    const next = step(root.current, e.currentTarget, dir);
    next?.focus();
    next?.click();
  }
  return (
    <div ref={root} className="choice-group" role="radiogroup" aria-label={props.label} aria-invalid={props.invalid || undefined} aria-describedby={props.describedBy}>
      {props.options.map((o) => (
        <button
          key={o.value} type="button" role="radio" aria-checked={props.value === o.value}
          tabIndex={o.value === tabStop ? 0 : -1} className={`choice${props.value === o.value ? " on" : ""}`}
          onClick={() => props.onChange(o.value)} onKeyDown={(e) => onKey(e, o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Several choices at once as toggle buttons. Arrow keys move focus, Space or Enter toggles. One Tab stop for the group. */
export function ToggleGroup<T extends string>(props: {
  label: string; options: Option<T>[]; value: readonly T[]; onChange: (v: T[]) => void; invalid?: boolean; describedBy?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const tabStop = props.value[0] ?? props.options[0]?.value;
  const toggle = (v: T) => props.onChange(props.value.includes(v) ? props.value.filter((x) => x !== v) : [...props.value, v]);
  function onKey(e: KeyboardEvent<HTMLButtonElement>) {
    const dir = ARROWS[e.key];
    if (!dir || !root.current) return;
    e.preventDefault();
    step(root.current, e.currentTarget, dir)?.focus();
  }
  return (
    <div ref={root} className="choice-group" role="group" aria-label={props.label} aria-invalid={props.invalid || undefined} aria-describedby={props.describedBy}>
      {props.options.map((o) => (
        <button
          key={o.value} type="button" aria-pressed={props.value.includes(o.value)} tabIndex={o.value === tabStop ? 0 : -1}
          className={`choice${props.value.includes(o.value) ? " on" : ""}`} onClick={() => toggle(o.value)} onKeyDown={onKey}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
