// Which trade a receipt belongs to on a job:
//  1. a job with one trade: that trade;
//  2. otherwise the receipt's SKUs, looked up on the job's selected scopes (the product or the picked color SKU), when
//     every SKU that is found points to the same one trade;
//  3. otherwise unknown, and the receipt waits for a person.
import type { Division } from "../rules.ts";

export function pickDivision(jobDivisions: readonly Division[], skus: readonly string[], skuDivisions: ReadonlyMap<string, readonly Division[]>): Division | null {
  if (jobDivisions.length === 1) return jobDivisions[0];
  const found = new Set<Division>();
  for (const sku of skus) for (const d of skuDivisions.get(sku.trim().toUpperCase()) ?? []) found.add(d);
  if (found.size !== 1) return null;
  const [only] = found;
  return jobDivisions.includes(only) ? only : null;
}
