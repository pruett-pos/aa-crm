"use client";

import { en } from "@/i18n/en.ts";

/** A quantity with big minus and plus buttons; tapping the number still lets you type one. */
export function Stepper({ value, onChange, step = 1, label }: { value: string; onChange: (v: string) => void; step?: number; label: string }) {
  const n = parseFloat(value);
  const bump = (d: number) => {
    const next = Math.max(0, Math.round(((Number.isFinite(n) ? n : 0) + d) * 100) / 100);
    onChange(String(next));
  };
  return (
    <span className="stepper">
      <button type="button" className="secondary" aria-label={en.scope.decrease(label)} onClick={() => bump(-step)} disabled={!(n > step)}>-</button>
      <input aria-label={label} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />
      <button type="button" className="secondary" aria-label={en.scope.increase(label)} onClick={() => bump(step)}>+</button>
    </span>
  );
}
