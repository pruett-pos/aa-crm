// What changed between two versions of a carrier's estimate (a supplement). Pure.
import type { EstimateDiff } from "./types.ts";
import { matchKey } from "./mapping.ts";

type L = { section: string; description: string; quantity: number; unit: string; unitPriceCents: number; rcvCents: number };

/** Lines are matched by section and wording; a repeated line is matched in order. */
export function diffEstimates(before: L[], after: L[]): EstimateDiff {
  const keyed = (ls: L[]) => {
    const seen = new Map<string, number>();
    return ls.map((l) => {
      const base = `${matchKey(l.section)}|${matchKey(l.description)}`;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      return { key: `${base}|${n}`, l };
    });
  };
  const b = keyed(before), a = keyed(after);
  const bMap = new Map(b.map((x) => [x.key, x.l]));
  const aKeys = new Set(a.map((x) => x.key));
  const pick = (l: L) => ({ section: l.section, description: l.description, quantity: l.quantity, unit: l.unit, rcvCents: l.rcvCents });
  const out: EstimateDiff = { added: [], removed: [], changed: [], rcvBeforeCents: 0, rcvAfterCents: 0, rcvDiffCents: 0 };
  for (const { key, l } of a) {
    const old = bMap.get(key);
    if (!old) { out.added.push(pick(l)); continue; }
    if (old.quantity !== l.quantity || old.unitPriceCents !== l.unitPriceCents || old.rcvCents !== l.rcvCents) {
      out.changed.push({
        key, section: l.section, description: l.description,
        before: { quantity: old.quantity, unitPriceCents: old.unitPriceCents, rcvCents: old.rcvCents },
        after: { quantity: l.quantity, unitPriceCents: l.unitPriceCents, rcvCents: l.rcvCents },
      });
    }
  }
  for (const { key, l } of b) if (!aKeys.has(key)) out.removed.push(pick(l));
  out.rcvBeforeCents = before.reduce((s, l) => s + l.rcvCents, 0);
  out.rcvAfterCents = after.reduce((s, l) => s + l.rcvCents, 0);
  out.rcvDiffCents = out.rcvAfterCents - out.rcvBeforeCents;
  return out;
}

export const diffIsEmpty = (d: EstimateDiff) => d.added.length === 0 && d.removed.length === 0 && d.changed.length === 0;

/** One line for the supplements list, e.g. "Revision 2: 1 added, 2 changed, RCV +$1,234.56". */
export function diffSummary(revision: number, d: EstimateDiff): string {
  const parts = [
    d.added.length ? `${d.added.length} added` : null,
    d.removed.length ? `${d.removed.length} removed` : null,
    d.changed.length ? `${d.changed.length} changed` : null,
  ].filter(Boolean);
  const sign = d.rcvDiffCents < 0 ? "-" : "+";
  const amt = (Math.abs(d.rcvDiffCents) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `Xactimate revision ${revision}: ${parts.length ? parts.join(", ") : "no line changes"}, RCV ${sign}$${amt}`;
}
