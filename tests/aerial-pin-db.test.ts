// The pin columns and the Prisma store's pin handling against a real Postgres. Needs TEST_DATABASE_URL (skipped without it).
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { loadMigrations, runMigrations } from "../src/lib/migrate/runner.ts";

const adminUrl = process.env.TEST_DATABASE_URL;
const skip = adminUrl ? false : "TEST_DATABASE_URL is not set";

test("real database: a pin is saved with who pinned it, shows on the estimate, and survives a new claim", { skip }, async () => {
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
    const user = (await c.query(`INSERT INTO users (full_name, email, role) VALUES ('Casey CSR', 'casey@x.test', 'csr') RETURNING id`)).rows[0].id;
    const cust = (await c.query(`INSERT INTO customers (first_name, last_name) VALUES ('A', 'B') RETURNING id`)).rows[0].id;
    const prop = (await c.query(`INSERT INTO properties (customer_id, street, city, zip, market) VALUES ($1, '1 Rural Rd', 'West Plains', '65775', 'west_plains') RETURNING id`, [cust])).rows[0].id;

    process.env.DATABASE_URL = u.toString();
    delete g.__aaDb;
    const { getDb } = await import("../src/lib/db.ts");
    const { createPrismaAerialStore } = await import("../src/lib/aerial/prisma-store.ts");
    const store = createPrismaAerialStore(getDb());

    const now = new Date("2026-12-04T15:00:00Z");
    assert.equal(await store.claim(prop, now, { staleBefore: now, force: true }), true);
    await store.savePin(prop, { lat: 36.7311, lng: -91.8524, by: user, at: now });
    const e = (await store.getEstimate(prop))!;
    assert.equal(e.pin?.byName, "Casey CSR");
    assert.equal(e.pin?.lat, 36.7311);
    assert.equal(e.pin?.at?.toISOString(), now.toISOString());

    // A later "Fetch again" claims the row again and saves a failure: the pin stays.
    await store.saveFailure(prop, { status: "no_data", error: "first", attempts: 1 });
    assert.equal(await store.claim(prop, now, { staleBefore: now, force: true }), true);
    await store.saveFailure(prop, { status: "no_data", error: "x", attempts: 1 });
    assert.equal((await store.getEstimate(prop))!.pin?.lng, -91.8524);
  } finally {
    await g.__aaDb?.$disconnect();
    g.__aaDb = prevDb as never;
    if (prevUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevUrl;
    await c.end();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
});
