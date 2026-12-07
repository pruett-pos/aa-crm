import { greetingFor, type Greeting } from "./greeting.ts";
import { localDate } from "../commission/periods.ts";

/** What the greeting needs from storage. The Prisma version is in prisma-store.ts; tests use a fake. */
export interface RoofusStore {
  get(userId: string): Promise<{ seenOn: string | null; voice: boolean } | null>;
  /** Atomically record that the person closed the card on this company-time date. True only if it changed. */
  markSeen(userId: string, date: string): Promise<boolean>;
  setVoice(userId: string, on: boolean): Promise<void>;
}

export async function loadGreeting(
  store: RoofusStore, user: { id: string; fullName: string; lang?: string | null }, now: Date, extra: { materialLists?: number } = {},
): Promise<Greeting> {
  const row = await store.get(user.id);
  return greetingFor({ fullName: user.fullName, now, seenOn: row?.seenOn ?? null, voice: row?.voice ?? true, lang: user.lang, materialLists: extra.materialLists });
}

/** Closes today's card for this person. The server picks the day, never the client. */
export function markGreetingSeen(store: RoofusStore, userId: string, now: Date): Promise<boolean> {
  return store.markSeen(userId, localDate(now));
}

export const setRoofusVoice = (store: RoofusStore, userId: string, on: boolean) => store.setVoice(userId, on);
