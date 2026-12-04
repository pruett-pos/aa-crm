import { DEFAULT_WASTE_PCT } from "../rules.ts";
import type { MeasurementRecord } from "./types.ts";
import { squaresWithWaste } from "./parse.ts";

/** The pitch covering the most roof area ("6/12"), or null with no pitch data. Ties go to the first listed. */
export function dominantPitch(pitches: MeasurementRecord["pitches"]): string | null {
  let best: { pitch: string; areaSqft: number } | null = null;
  for (const p of pitches) if (!best || p.areaSqft > best.areaSqft) best = p;
  return best ? best.pitch : null;
}

/** Squares to pre-fill on a new roofing material line: measured area plus the default waste. Null if nothing measured. */
export function defaultSquares(roofAreaSqft: number | null | undefined, wastePct: number = DEFAULT_WASTE_PCT): number | null {
  if (!roofAreaSqft || roofAreaSqft <= 0) return null;
  return squaresWithWaste(roofAreaSqft, wastePct);
}
