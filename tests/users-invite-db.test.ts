// The Prisma store's invite recording (user columns + audit row in one transaction) against a real Postgres. Needs TEST_DATABASE_URL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { loadMigrations, runMigrations } from "../src/lib/migrate/runner.ts";
import { INVITE_ERROR_TEXT } from "../src/lib/users/service.ts";

const adminUrl = process.env.TEST_DATABASE_URL;
const skip = adminUrl ? false : "TEST_DATABASE_URL is not set";

test("real database: invite result and its audit entry are saved together", { skip }, async () => {
  const name = `aacrm_test_${randomBytes(4).toString("hex")}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(adminUrl!);
  u.pathname = `/${name}`;
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  const g = globalThis as unknown as { __aaDb?: { $disconnect(): Promise<void> } };
  const prevUrl = process.env.DATABASE_URL, prevDb = g.__aaDb;
  try {
    await runMigrations(c, loadMigrations(new URL("../db", import.meta.url).pathname));
    const id = (await c.query(`INSERT INTO users (full_name, email, role) VALUES ('Pat', 'pat@x.test', 'estimator') RETURNING id`)).rows[0].id;
    const actorRow = (await c.query(`INSERT INTO users (full_name, email, role) VALUES ('Boss', 'boss@x.test', 'admin') RETURNING id`)).rows[0].id;
    assert.equal((await c.query(`SELECT invite_sent_at, invite_error FROM users WHERE id=$1`, [id])).rows[0].invite_sent_at, null);

    process.env.DATABASE_URL = u.toString();
    delete g.__aaDb;
    const { getDb } = await import("../src/lib/db.ts");
    const { createPrismaUserAdminStore } = await import("../src/lib/users/prisma-store.ts");
    const store = createPrismaUserAdminStore(getDb());
    const actor = { id: actorRow, email: "boss@x.test" };

    const failed = await store.recordInvite(id, { ok: false }, { action: "user.invite_failed", entityType: "user", summary: "failed" }, actor);
    assert.equal(failed.inviteError, INVITE_ERROR_TEXT);
    assert.equal(failed.inviteSentAt, null);
    const sentAt = new Date("2026-12-04T15:00:00Z");
    const sent = await store.recordInvite(id, { ok: true, at: sentAt }, { action: "user.invite_sent", entityType: "user", summary: "sent" }, actor);
    assert.equal(sent.inviteError, null);
    assert.equal(sent.inviteSentAt?.toISOString(), sentAt.toISOString());
    const audits = (await c.query(`SELECT action, entity_id::text AS entity_id FROM audit_log WHERE entity_type='user' ORDER BY at`)).rows;
    assert.deepEqual(audits.map((a) => a.action), ["user.invite_failed", "user.invite_sent"]);
    assert.ok(audits.every((a) => a.entity_id === id));
  } finally {
    await g.__aaDb?.$disconnect();
    g.__aaDb = prevDb as never;
    if (prevUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevUrl;
    await c.end();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
});
