import { getDb } from "../db.ts";
import type { RoofusStore } from "./service.ts";

const iso = (d: Date) => d.toISOString().slice(0, 10); // a Postgres date column comes back as midnight UTC

export function prismaRoofusStore(): RoofusStore {
  return {
    async get(userId) {
      const u = await getDb().user.findUnique({ where: { id: userId }, select: { roofusGreetedOn: true, roofusVoice: true } });
      return u && { seenOn: u.roofusGreetedOn ? iso(u.roofusGreetedOn) : null, voice: u.roofusVoice };
    },
    // One conditional UPDATE: two tabs or a double tap change the row once, and an older date never replaces a newer one.
    async markSeen(userId, date) {
      const n = await getDb().$executeRaw`UPDATE users SET roofus_greeted_on = ${date}::date WHERE id = ${userId}::uuid AND (roofus_greeted_on IS NULL OR roofus_greeted_on < ${date}::date)`;
      return n === 1;
    },
    async setVoice(userId, on) {
      await getDb().user.update({ where: { id: userId }, data: { roofusVoice: on } });
    },
  };
}
