// Migration 029 and the Prisma template store against a real Postgres. Needs TEST_DATABASE_URL; skipped without it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { loadMigrations, runMigrations } from "../src/lib/migrate/runner.ts";
import type { TemplateLine } from "../src/lib/estimating/templates.ts";
import { migrateAssemblyLines, type AssemblyLine } from "./helpers/old-assemblies.ts";

const adminUrl = process.env.TEST_DATABASE_URL;
const skip = adminUrl ? false : "TEST_DATABASE_URL is not set";
const all = loadMigrations(new URL("../db", import.meta.url).pathname);
const upTo028 = all.slice(0, all.findIndex((m) => m.id === "029_scope_templates"));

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

const strip = (l: TemplateLine) => ({ ...l, id: undefined });

test("migration 029 copies the roofing assemblies into one company Roofing template with the same formulas", { skip }, async () => {
  await withDb(async (c) => {
    assert.equal(upTo028.at(-1)!.id, "028_hover_assignee");
    await runMigrations(c, upTo028);
    const pid = async (sku: string) => (await c.query(`INSERT INTO products (pruett_sku, name, unit, retail_cents) VALUES ($1, $1, 'ea', 1000) RETURNING id`, [sku])).rows[0].id as string;
    const shingle = await pid("SHG"), starter = await pid("STR"), ridge = await pid("RDG"), nails = await pid("NLS");
    const rows: AssemblyLine[] = [
      { tier: "good", role: "shingles", kind: "material", productId: shingle, description: null, unit: null, coverage: null, unitCostCents: null, sortOrder: 10, enabled: true },
      { tier: "good", role: "starter", kind: "material", productId: starter, description: null, unit: null, coverage: 120, unitCostCents: null, sortOrder: 20, enabled: true },
      { tier: "good", role: "ridge_cap", kind: "material", productId: ridge, description: null, unit: null, coverage: null, unitCostCents: null, sortOrder: 30, enabled: false },
      { tier: "good", role: "nails", kind: "material", productId: nails, description: null, unit: null, coverage: 1.5, unitCostCents: null, sortOrder: 30, enabled: true },
      { tier: "good", role: "ice_water", kind: "material", productId: null, description: null, unit: null, coverage: null, unitCostCents: null, sortOrder: 40, enabled: true },
      { tier: "good", role: "tear_off", kind: "labor", productId: null, description: "Tear off and haul", unit: null, coverage: null, unitCostCents: 1800, sortOrder: 100, enabled: true },
      { tier: "good", role: "ridge_cap_labor", kind: "labor", productId: null, description: null, unit: "LF", coverage: null, unitCostCents: 150, sortOrder: 110, enabled: true },
      { tier: "best", role: "steep_labor", kind: "labor", productId: null, description: "  ", unit: null, coverage: null, unitCostCents: null, sortOrder: 5, enabled: true },
      { tier: "best", role: "valley_labor", kind: "labor", productId: null, description: null, unit: null, coverage: null, unitCostCents: 120, sortOrder: 5, enabled: true },
      { tier: "best", role: "mystery", kind: "material", productId: null, description: null, unit: null, coverage: null, unitCostCents: null, sortOrder: 1, enabled: true },
    ];
    for (const r of rows) {
      await c.query(
        `INSERT INTO roofing_assembly_lines (tier, role, kind, product_id, description, unit, coverage, unit_cost_cents, sort_order, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [r.tier, r.role, r.kind, r.productId, r.description, r.unit, r.coverage, r.unitCostCents, r.sortOrder, r.enabled],
      );
    }
    const before = (await c.query(`SELECT * FROM roofing_assembly_lines ORDER BY tier, role`)).rows;

    await runMigrations(c, all);
    const t = (await c.query(`SELECT * FROM scope_templates`)).rows;
    assert.equal(t.length, 1);
    assert.deepEqual([t[0].name, t[0].division, t[0].owner_id, t[0].tiered, t[0].ballpark_default, t[0].source], ["Roofing", "roofing", null, true, true, "roofing_assemblies"]);

    const lines = (await c.query(`SELECT * FROM scope_template_lines WHERE template_id = $1 ORDER BY tier, sort_order`, [t[0].id])).rows;
    const got: TemplateLine[] = lines.map((l) => ({
      tier: l.tier, sortOrder: l.sort_order, enabled: l.enabled, kind: l.kind, productId: l.product_id, description: l.description, unit: l.unit,
      unitCostCents: l.unit_cost_cents === null ? null : Number(l.unit_cost_cents), qtyMode: l.qty_mode,
      auto: { measureKey: l.measure_key, factor: Number(l.factor), factorOp: l.factor_op, wasteBps: l.waste_bps, rounding: l.rounding },
      fixedQty: null,
    }));
    const want = migrateAssemblyLines(rows).sort((a, b) => a.tier!.localeCompare(b.tier!) || a.sortOrder - b.sortOrder);
    assert.deepEqual(got.map(strip), want.map(strip));
    assert.equal(got.length, 9, "the unknown role is not copied");
    assert.ok(got.some((l) => l.enabled === false), "a disabled row stays disabled");

    // The old table is untouched, and running the migrations again copies nothing twice.
    assert.deepEqual((await c.query(`SELECT * FROM roofing_assembly_lines ORDER BY tier, role`)).rows, before);
    await c.query((all.find((m) => m.id === "029_scope_templates"))!.sql);
    assert.equal((await c.query(`SELECT count(*)::int AS n FROM scope_templates`)).rows[0].n, 1);
  });
});

test("migration 029 on a database with no assembly settings makes no template", { skip }, async () => {
  await withDb(async (c) => {
    await runMigrations(c, all);
    assert.equal((await c.query(`SELECT count(*)::int AS n FROM scope_templates`)).rows[0].n, 0);
    const cols = (await c.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'scope_items' AND column_name IN ('auto_spec','qty_manual') ORDER BY 1`)).rows;
    assert.deepEqual(cols.map((r) => r.column_name), ["auto_spec", "qty_manual"]);
  });
});

test("Prisma stores: templates round-trip, one ballpark flag, promote; scope lines keep their formula and manual flag", { skip }, async () => {
  await withDb(async (c, url) => {
    await runMigrations(c, all);
    const g = globalThis as unknown as { __aaDb?: { $disconnect(): Promise<void> } };
    const prevUrl = process.env.DATABASE_URL, prevDb: unknown = g.__aaDb;
    process.env.DATABASE_URL = url;
    delete g.__aaDb;
    try {
      const est = (await c.query(`INSERT INTO users (full_name, email, role) VALUES ('Pat Estimator', 'pat@x.test', 'estimator') RETURNING id`)).rows[0].id as string;
      const adm = (await c.query(`INSERT INTO users (full_name, email, role) VALUES ('Boss', 'boss@x.test', 'admin') RETURNING id`)).rows[0].id as string;
      const prod = (await c.query(`INSERT INTO products (pruett_sku, name, unit, retail_cents) VALUES ('SHG', 'Shingles', 'sq', 10000) RETURNING id`)).rows[0].id as string;
      const { getDb } = await import("../src/lib/db.ts");
      const { createPrismaTemplateStore } = await import("../src/lib/estimating/template-prisma-store.ts");
      const store = createPrismaTemplateStore(getDb());
      const auto = { measureKey: "roof_squares" as const, factor: 3, factorOp: "per" as const, wasteBps: 1000, rounding: "up" as const };
      const base = { division: "roofing" as const, tiered: true, notes: "n", lines: [
        { tier: "good" as const, sortOrder: 10, enabled: true, kind: "material" as const, productId: prod, description: null, unit: null, unitCostCents: null, qtyMode: "measure" as const, auto, fixedQty: null },
        { tier: null, sortOrder: 20, enabled: false, kind: "labor" as const, productId: null, description: "Haul", unit: "ea", unitCostCents: 30000, qtyMode: "fixed" as const, auto: null, fixedQty: 1.5 },
        { tier: null, sortOrder: 30, enabled: true, kind: "misc" as const, productId: null, description: "Permit", unit: "ea", unitCostCents: 0, qtyMode: "site" as const, auto: null, fixedQty: null },
      ] };
      const a = await store.create({ ...base, name: "A", ballparkDefault: true, ownerId: null, createdBy: adm, source: null });
      assert.deepEqual(a.lines.map(({ id: _i, ...l }) => { void _i; return l; }), base.lines);
      const mine = await store.create({ ...base, name: "Mine", ballparkDefault: false, ownerId: est, createdBy: est, source: "scope" });
      assert.equal((await store.list()).find((t) => t.id === mine.id)!.ownerName, "Pat Estimator");
      const b = await store.create({ ...base, name: "B", ballparkDefault: true, ownerId: null, createdBy: adm, source: null });
      assert.equal((await store.ballparkTemplate())!.id, b.id);
      await store.update(a.id, { ...base, name: "A2", ballparkDefault: true, lines: base.lines.slice(0, 1) });
      assert.equal((await store.ballparkTemplate())!.id, a.id);
      assert.equal((await store.get(a.id))!.lines.length, 1);
      const p = await store.promote(mine.id, adm, new Date("2026-12-01T00:00:00Z"));
      assert.deepEqual([p.ownerId, p.promotedBy], [null, adm]);
      assert.equal(await store.get("not-a-uuid"), null);
      await store.remove(b.id);
      assert.equal(await store.get(b.id), null);
      // A template line keeps its product from being deleted.
      const { createPrismaCatalogStore } = await import("../src/lib/catalog/prisma-store.ts");
      await assert.rejects(createPrismaCatalogStore(getDb()).remove(prod), /template/);

      // Scope lines: the formula and the manual flag are stored and read back.
      const cust = (await c.query(`INSERT INTO customers (first_name, last_name) VALUES ('C', 'D') RETURNING id`)).rows[0].id;
      const prop = (await c.query(`INSERT INTO properties (customer_id, street, city, zip, market) VALUES ($1, '1 Main', 'Town', '65775', (enum_range(NULL::market))[1]) RETURNING id`, [cust])).rows[0].id;
      const job = (await c.query(`INSERT INTO jobs (property_id, job_type, divisions, source, estimator_id) VALUES ($1, 'retail', '{roofing}', (enum_range(NULL::lead_source))[1], $2) RETURNING id`, [prop, est])).rows[0].id as string;
      const { createPrismaScopeStore } = await import("../src/lib/scopes/prisma-store.ts");
      const { computeScope } = await import("../src/lib/scopes/service.ts");
      const scopes = createPrismaScopeStore(getDb());
      const products = await scopes.listProducts();
      const saved = await scopes.saveScope(job, computeScope({ division: "roofing", tier: "good", title: "Good", targetMarginBps: 4000, items: [
        { kind: "material", productId: prod, quantity: 93, auto, manual: true },
        { kind: "material", productId: prod, quantity: 5 },
      ] }, products, ["roofing"]));
      assert.deepEqual(saved.items.map((i) => [i.auto, i.manual]), [[auto, true], [null, false]]);
      assert.deepEqual((await scopes.listScopes(job))[0].items.map((i) => [i.auto, i.manual]), [[auto, true], [null, false]]);
    } finally {
      await (g.__aaDb as { $disconnect(): Promise<void> } | undefined)?.$disconnect();
      g.__aaDb = prevDb as never;
      if (prevUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevUrl;
    }
  });
});
