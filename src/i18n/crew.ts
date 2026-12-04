import { en } from "./en.ts";
import { ru } from "./ru.ts";

export const LANGS = ["en", "ru"] as const;
export type Lang = (typeof LANGS)[number];
export const parseLang = (v: unknown): Lang => (v === "ru" ? "ru" : "en");

type Widen<T> = T extends string ? string : T extends (...a: infer A) => string ? (...a: A) => string : { [K in keyof T]: Widen<T[K]> };
/** en.crew plus the production page blocks, which are defined once (en.production, en.photos, en.workorders) and reused here. */
const enAll = { ...en.crew, production: en.production, photos: en.photos, workorders: en.workorders, roofus: en.roofus };
export type CrewStrings = Widen<typeof enAll>;
export type DeepPartial<T> = T extends (...a: never[]) => unknown ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

/** `over` on top of `base`, key by key. Anything `over` lacks falls back to `base`. */
export function mergeStrings<T>(base: T, over: DeepPartial<T> | undefined): T {
  if (!over || typeof base !== "object" || base === null) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    if (v === undefined) continue;
    const b = (base as Record<string, unknown>)[k];
    out[k] = typeof b === "object" && b !== null && typeof v === "object" ? mergeStrings(b, v as never) : v;
  }
  return out as T;
}

/** The crew-facing strings in this language. English is the fallback for anything not translated. */
export function crewStrings(lang: Lang | string | null | undefined): CrewStrings {
  return lang === "ru" ? mergeStrings<CrewStrings>(enAll as CrewStrings, ru as DeepPartial<CrewStrings>) : (enAll as CrewStrings);
}

/** A punchlist item's label in this language (the Russian label is optional, so English is the fallback). */
export const punchLabel = (item: { labelEn: string; labelRu: string | null }, lang: Lang | string | null | undefined) =>
  lang === "ru" && item.labelRu && item.labelRu.trim() !== "" ? item.labelRu : item.labelEn;
