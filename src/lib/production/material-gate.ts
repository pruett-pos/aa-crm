import type { Division } from "../rules.ts";

/** A material line of a chosen package, as far as the material-list gate cares. */
export type GateLine = { division: Division; familyId?: string | null; pickedProductId?: string | null };

/**
 * How many family lines ("any color") still have no exact color SKU picked. Only family lines count: a plain product
 * line already names its SKU, and its free-text color is optional. A trade an admin has overridden counts as complete.
 * This one count gates recording the materials order, issuing a work order and confirming a trade.
 */
export function missingPicks(lines: readonly GateLine[], opts: { division?: Division; overridden?: readonly Division[] } = {}): number {
  return lines.filter((l) =>
    !!l.familyId && !l.pickedProductId
    && (opts.division === undefined || l.division === opts.division)
    && !(opts.overridden ?? []).includes(l.division)).length;
}
