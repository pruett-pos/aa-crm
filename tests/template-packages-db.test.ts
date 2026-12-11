// Migration 031 and the Prisma package store against a real Postgres. Needs TEST_DATABASE_URL; skipped without it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { loadMigrations, runMigrations } from "../src/lib/migrate/runner.ts";

const adminUrl = process.env.TEST_DATABASE_URL;
const skip = adminUrl ? false : "TEST_DATABASE_URL is not set";
const all = loadMigrations(new URL("../db", import.meta.url).pathname);

async function withDb(fn: (c: pg.Client, url: string) => Promise<void>) {
  const name = `aacrm_test_${randomBytes(4).toString("hex")}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(adminUrl!);
  u.pathname = `/${name}`;
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  try {
    await fn(c, u.toString());
  } finally {
    await c.end();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

test("migration 031: one template per trade per package; a used template can't be deleted; re-running is safe", { skip }, async () => {
  await withDb(async (c) => {
    await runMigrations(c, all);
    const tmpl = async (name: string, division: string) =>
      (await c.query(`INSERT INTO scope_templates (name, division) VALUES ($1, $2) RETURNING id`, [name, division])).rows[0].id as string;
    const roofA = await tmpl("Roof A", "roofing"), roofB = await tmpl("Roof B", "roofing"), gut = await tmpl("Gutters", "gutters");
    const pkg = (await c.query(`INSERT INTO template_packages (name) VALUES ('Storm') RETURNING id`)).rows[0].id as string;
    await c.query(`INSERT INTO template_package_items (package_id, template_id, division) VALUES ($1, $2, 'roofing'), ($1, $3, 'gutters')`, [pkg, roofA, gut]);
    await assert.rejects(c.query(`INSERT INTO template_package_items (package_id, template_id, division) VALUES ($1, $2, 'roofing')`, [pkg, roofB]), /template_package_items_one_per_trade/);
    await assert.rejects(c.query(`DELETE FROM scope_templates WHERE id = $1`, [gut]), /foreign key/);
    await c.query(`DELETE FROM scope_templates WHERE id = $1`, [roofB]);
    // Deleting the package takes its items with it; then the template can go.
    await c.query(`DELETE FROM template_packages WHERE id = $1`, [pkg]);
    await c.query(`DELETE FROM scope_templates WHERE id = $1`, [gut]);
    const sql = all.find((m) => m.id === "031_template_packages")!;
    await c.query(sql.sql);
  });
});

test("Prisma package store: round-trip in trade order, replace items, promote, used-by lookup", { skip }, async () => {
  await withDb(async (c, url) => {
    await runMigrations(c, all);
    const g = globalThis as unknown as { __aaDb?: { $disconnect(): Promise<void> } };
    const prevUrl = process.env.DATABASE_URL, prevDb: unknown = g.__aaDb;
    process.env.DATABASE_URL = url;
    delete g.__aaDb;
    try {
      const est = (await c.query(`INSERT INTO users (full_name, email, role) VALUES ('Pat Estimator', 'pat@x.test', 'estimator') RETURNING id`)).rows[0].id as string;
      const adm = (await c.query(`INSERT INTO users (full_name, email, role) VALUES ('Boss', 'boss@x.test', 'admin') RETURNING id`)).rows[0].id as string;
      const tmpl = async (name: string, division: string, owner: string | null = null) =>
        (await c.query(`INSERT INTO scope_templates (name, division, owner_id, tiered) VALUES ($1, $2, $3, $4) RETURNING id`, [name, division, owner, division === "roofing"])).rows[0].id as string;
      const roof = await tmpl("Roof G/B/B", "roofing"), gut = await tmpl("Gutters", "gutters", est), sid = await tmpl("Siding", "siding");
      const { getDb } = await import("../src/lib/db.ts");
      const { createPrismaPackageStore } = await import("../src/lib/estimating/package-prisma-store.ts");
      const store = createPrismaPackageStore(getDb());

      const p = await store.create({ name: "Storm", notes: "Hail", ownerId: est, createdBy: est, items: [{ templateId: gut, division: "gutters" }, { templateId: roof, division: "roofing" }] });
      assert.equal(p.ownerName, "Pat Estimator");
      assert.deepEqual(p.items.map((i) => [i.division, i.templateName, i.tiered, i.templateOwnerId]), [["roofing", "Roof G/B/B", true, null], ["gutters", "Gutters", false, est]]);
      assert.deepEqual((await store.usingTemplate(gut)).map((x) => x.name), ["Storm"]);
      assert.deepEqual(await store.usingTemplate("not-a-uuid"), []);
      assert.equal(await store.get("nope"), null);

      const u = await store.update(p.id, { name: "Full exterior", notes: null, items: [{ templateId: roof, division: "roofing" }, { templateId: sid, division: "siding" }] });
      assert.deepEqual(u.items.map((i) => i.division), ["roofing", "siding"]);
      assert.deepEqual(await store.usingTemplate(gut), []);
      await assert.rejects(store.update(p.id, { name: "x", notes: null, items: [{ templateId: roof, division: "roofing" }, { templateId: sid, division: "roofing" }] }));
      assert.deepEqual((await store.get(p.id))!.items.map((i) => i.division), ["roofing", "siding"], "a refused update changes nothing");

      const pr = await store.promote(p.id, adm, new Date("2026-12-01T00:00:00Z"));
      assert.equal(pr.ownerId, null);
      assert.equal(pr.promotedBy, adm);
      assert.equal((await store.list()).length, 1);
      await store.remove(p.id);
      assert.equal((await store.list()).length, 0);
    } finally {
      await (g.__aaDb as { $disconnect(): Promise<void> } | undefined)?.$disconnect();
      g.__aaDb = prevDb as never;
      if (prevUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevUrl;
    }
  });
});
