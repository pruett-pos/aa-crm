/** Choosing the browser voice for Roofus. Pure, so it can be tested without a browser. */

export type VoiceInfo = { name: string; lang: string };

/** The language Roofus speaks in: Australian English for everyone, Russian for crew leaders who chose Russian. */
export function speechLang(lang: string | null | undefined): "en-AU" | "ru-RU" {
  return lang === "ru" ? "ru-RU" : "en-AU";
}

const MALE_HINT = /\b(james|lee|male)\b/i;
const norm = (l: string) => l.replace("_", "-").toLowerCase();
const isLang = (v: VoiceInfo, tag: string) => norm(v.lang) === tag.toLowerCase();

/**
 * The voice to use, and the language to set on the utterance.
 * en-AU is preferred (a male-sounding name first); with no en-AU voice, an en-US voice and en-US (the old behavior);
 * with neither, no voice at all, so the browser speaks in its default voice. Russian keeps ru-RU.
 */
export function pickVoice<V extends VoiceInfo>(voices: readonly V[], lang: string | null | undefined): { lang: string; voice: V | null } {
  if (lang === "ru") return { lang: "ru-RU", voice: voices.find((v) => isLang(v, "ru-RU")) ?? null };
  const au = voices.filter((v) => isLang(v, "en-AU"));
  if (au.length > 0) return { lang: "en-AU", voice: au.find((v) => MALE_HINT.test(v.name)) ?? au[0]! };
  return { lang: "en-US", voice: voices.find((v) => isLang(v, "en-US")) ?? null };
}
