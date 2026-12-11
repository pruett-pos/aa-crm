import type { Division } from "../rules.ts";
import { TIERS, type StoredScope, type Tier } from "../scopes/types.ts";
import { customerLines } from "../scopes/service.ts";

/**
 * Presentation mode: what the customer sees on the estimator's tablet. Built from a whitelist, so
 * cost, margin, target margin and commission never reach the page at all.
 */
export type PresentedOption = {
  scopeId: string;
  tier: Tier;
  title: string;
  saleCents: number;
  included: { description: string; quantity: number; unit: string | null }[];
  /** Filled only when financing terms exist. There is no financing data yet, so this is always null. */
  monthlyCents: number | null;
};
export type PresentedTrade = {
  division: Division;
  selectedTier: Tier | null;
  options: PresentedOption[];
};

export function presentationView(
  scopes: StoredScope[], trades: { division: Division; selectedTier: Tier | null }[],
): PresentedTrade[] {
  return trades.map((t) => ({
    division: t.division,
    selectedTier: t.selectedTier,
    options: TIERS.flatMap((tier) => {
      const s = scopes.find((x) => x.division === t.division && x.tier === tier);
      // Unpriced or empty packages can't be chosen, so they are not offered.
      if (!s || s.saleCents <= 0 || s.items.length === 0) return [];
      return [{
        scopeId: s.id, tier, title: s.title, saleCents: s.saleCents,
        included: customerLines(s).map((i) => ({ description: i.description, quantity: i.quantity, unit: i.unit ?? null })),
        monthlyCents: null,
      }];
    }),
  }));
}

export type PresentStep =
  | { kind: "choose"; division: Division }
  | { kind: "prepare" }
  | { kind: "sign" }
  | { kind: "signed" };

/** What the main button on the presentation screen does next. */
export function nextPresentationStep(info: {
  trades: { division: Division; selectedTier: Tier | null }[];
  document: { status: "draft" | "signed" } | null;
}): PresentStep {
  if (info.document?.status === "signed") return { kind: "signed" };
  const open = info.trades.find((t) => t.selectedTier === null);
  if (open || info.trades.length === 0) return { kind: "choose", division: (open ?? info.trades[0]).division };
  return info.document?.status === "draft" ? { kind: "sign" } : { kind: "prepare" };
}

/** After signing: take the deposit only when the existing deposit rule requires one. */
export function postSignStep(info: { depositRequiredCents: number }): "deposit" | "done" {
  return info.depositRequiredCents > 0 ? "deposit" : "done";
}
