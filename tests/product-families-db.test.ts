// Migration 032 (product families) and its Prisma stores against a real Postgres. Needs TEST_DATABASE_URL; skipped without it.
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

test("migration 032 and the Prisma stores: families, family lines, picks, the gate and the sync", { skip }, async () => {
  await withDb(async (c, url) => {
    await runMigrations(c, all);
    assert.ok(all.some((m) => m.id === "032_product_families"));
    const g = globalThis as unknown as { __aaDb?: { $disconnect(): Promise<void> } };
    const prevUrl = process.env.DATABASE_URL, prevDb: unknown = g.__aaDb;
    process.env.DATABASE_URL = url;
    delete g.__aaDb;
    try {
      const q = async (sql: string, args: unknown[] = []) => (await c.query(sql, args)).rows;
      const adm = (await q(`INSERT INTO users (full_name, email, role) VALUES ('Boss', 'boss@x.test', 'admin') RETURNING id`))[0].id as string;
      const est = (await q(`INSERT INTO users (full_name, email, role) VALUES ('Pat', 'pat@x.test', 'estimator') RETURNING id`))[0].id as string;
      const prod = async (sku: string, name: string, retail: number, cost: number) =>
        (await q(`INSERT INTO products (pruett_sku, name, unit, retail_cents, cost_cents, source) VALUES ($1, $2, 'sq', $3, $4, 'pruett') RETURNING id`, [sku, name, retail, cost]))[0].id as string;
      const blk = await prod("HL-BLK", "MALARKEY HIGHLANDER BLACK", 13_500, 11_880);
      const sg = await prod("HL-SG", "MALARKEY HIGHLANDER STORM GRAY", 14_000, 12_320);
      const nails = await prod("NAILS", "COIL NAILS", 4_000, 3_520);

      const { getDb } = await import("../src/lib/db.ts");
      const { createPrismaFamilyStore, createPrismaCatalogStore } = await import("../src/lib/catalog/prisma-store.ts");
      const { createFamily, deleteFamily } = await import("../src/lib/catalog/families.ts");
      const families = createPrismaFamilyStore(getDb());
      const d = { store: families, audit: async () => undefined };
      const fam = await createFamily(d, { name: "Malarkey Highlander shingles", unit: "sq" }, adm, [blk, sg]);
      assert.equal(fam.costCents, 12_320);
      await assert.rejects(() => createFamily(d, { name: "MALARKEY highlander shingles", unit: "sq" }, adm), /already/);

      // The nightly sync updates a member and adds a new SKU: links stay, the new SKU joins nothing.
      const catalog = createPrismaCatalogStore(getDb());
      await catalog.applyPriceSync({
        creates: [{ sku: "HL-WW", name: "MALARKEY HIGHLANDER WEATHERED WOOD", unit: "sq", retailCents: 13_500, costCents: 11_880, description2: null, category: null, vendor: null, vendorSku: null }],
        updates: [{ id: blk, fields: { name: "MALARKEY HIGHLANDER BLACK", unit: "sq", retailCents: 14_200, costCents: 12_500, description2: null, category: null, vendor: null, vendorSku: null }, price: { oldCostCents: 11_880, newCostCents: 12_500, oldRetailCents: 13_500, newRetailCents: 14_200 } }],
        deactivateIds: [sg], held: [], warnings: [], seen: 2,
      }, null);
      const fams = await q(`SELECT pruett_sku, family_id, active FROM products ORDER BY pruett_sku`);
      assert.deepEqual(fams.map((r) => [r.pruett_sku, r.family_id, r.active]), [["HL-BLK", fam.id, true], ["HL-SG", fam.id, false], ["HL-WW", null, true], ["NAILS", null, true]]);
      await q(`UPDATE products SET active = true WHERE id = $1`, [sg]);

      // A job with a roofing scope that has a family line and a plain line.
      const cust = (await q(`INSERT INTO customers (first_name, last_name) VALUES ('Test', 'Customer') RETURNING id`))[0].id;
      const prop = (await q(`INSERT INTO properties (customer_id, street, city, zip, market) VALUES ($1, '123 Test St', 'Town', '65775', (enum_range(NULL::market))[1]) RETURNING id`, [cust]))[0].id;
      const job = (await q(`INSERT INTO jobs (property_id, job_type, divisions, source, estimator_id) VALUES ($1, 'retail', '{roofing}', (enum_range(NULL::lead_source))[1], $2) RETURNING id`, [prop, est]))[0].id as string;
      const { createPrismaScopeStore } = await import("../src/lib/scopes/prisma-store.ts");
      const { computeScope } = await import("../src/lib/scopes/service.ts");
      const scopes = createPrismaScopeStore(getDb());
      const famEntries = await scopes.listFamilies();
      assert.deepEqual(famEntries.map((f) => [f.name, f.costCents, f.members.length]), [["Malarkey Highlander shingles", 12_500, 2]]);   // Black's new cost is now the highest
      const saved = await scopes.saveScope(job, computeScope({ division: "roofing", tier: "good", title: "Good", targetMarginBps: 4000, items: [
        { kind: "material", familyId: fam.id, quantity: 30 },
        { kind: "material", productId: nails, quantity: 2 },
      ] }, await scopes.listProducts(), ["roofing"], famEntries));
      const read = (await scopes.listScopes(job))[0].items;
      assert.deepEqual(read.map((i) => [i.familyId ?? null, i.productId ?? null, i.description, i.color]), [[fam.id, null, "Malarkey Highlander shingles", null], [null, nails, "COIL NAILS", null]]);

      // The database itself: a material line needs exactly one of product and family; a used family can't go.
      const scopeId = saved.id;
      await assert.rejects(() => q(`INSERT INTO scope_items (scope_id, kind, description, quantity, unit_cost_cents, unit_price_cents) VALUES ($1, 'material', 'x', 1, 1, 1)`, [scopeId]), /one_product_or_family/);
      await assert.rejects(() => q(`INSERT INTO scope_items (scope_id, kind, product_id, family_id, description, quantity, unit_cost_cents, unit_price_cents) VALUES ($1, 'material', $2, $3, 'x', 1, 1, 1)`, [scopeId, nails, fam.id]), /one_product_or_family/);
      await assert.rejects(() => q(`DELETE FROM product_families WHERE id = $1`, [fam.id]), /foreign key/);
      await assert.rejects(() => deleteFamily(d, fam.id), /still uses/);

      // Signed, chosen: the gate counts the family line; a pick clears it, and touches no price.
      await q(`UPDATE scopes SET selected = true WHERE id = $1`, [scopeId]);
      await q(`INSERT INTO documents (job_id, kind, file_url, status, signed_at) VALUES ($1, 'contract', '/x', 'signed', now())`, [job]);
      const { createPrismaWorkOrderStore } = await import("../src/lib/workorders/prisma-store.ts");
      const { createPrismaProductionStore } = await import("../src/lib/production/prisma-store.ts");
      const wo = createPrismaWorkOrderStore(getDb());
      const production = createPrismaProductionStore(getDb());
      assert.equal(await wo.picksMissing(job, "roofing"), 1);
      const open1 = await wo.openMaterialLists();
      assert.deepEqual(open1.map((o) => [o.jobId, o.customerName, o.address, o.estimatorId, o.trades]), [[job, "Test Customer", "123 Test St, Town", est, [{ division: "roofing", missing: 1 }]]]);
      assert.ok(open1[0].signedAt instanceof Date && Date.now() - open1[0].signedAt.getTime() < 60_000);   // counted from the contract's signed_at
      const famItem = read.find((i) => i.familyId)!;
      const prices = await q(`SELECT unit_cost_cents, unit_price_cents FROM scope_items WHERE scope_id = $1 ORDER BY sort_order`, [scopeId]);
      await production.transaction(job, async (tx) => {
        assert.deepEqual((await tx.chosenMaterialLines()).map((l) => [l.familyId, l.pickedProductId]), [[fam.id, null], [null, null]]);
        await tx.setPicks([{ itemId: famItem.id!, productId: sg }], est, new Date("2026-12-01T12:00:00Z"));
      });
      assert.deepEqual(await q(`SELECT unit_cost_cents, unit_price_cents FROM scope_items WHERE scope_id = $1 ORDER BY sort_order`, [scopeId]), prices);
      assert.equal(await wo.picksMissing(job, "roofing"), 0);
      assert.deepEqual(await wo.openMaterialLists(), []);                       // picked: no reminder any more
      assert.deepEqual((await wo.materials(job, "roofing")).map((m) => [m.description, m.sku, m.needsPick]), [["MALARKEY HIGHLANDER STORM GRAY", "HL-SG", false], ["COIL NAILS", "NAILS", false]]);
      // A picked product can't be deleted out from under the job.
      await assert.rejects(() => catalog.remove(sg), /uses/);

      // The admin override: counts as complete, with the reason and who.
      await production.transaction(job, (tx) => tx.setPicks([{ itemId: famItem.id!, productId: null }], est, new Date()));
      assert.equal(await wo.picksMissing(job, "roofing"), 1);
      await production.transaction(job, (tx) => tx.addOverride("roofing", "Customer picks on delivery day", adm));
      assert.equal(await wo.picksMissing(job, "roofing"), 0);
      assert.deepEqual(await wo.openMaterialLists(), []);                       // overridden trade: no reminder
      assert.deepEqual((await production.listOverrides(job)).map((o) => [o.division, o.reason, o.actorName]), [["roofing", "Customer picks on delivery day", "Boss"]]);
      await assert.rejects(() => q(`INSERT INTO material_list_overrides (job_id, division, reason) VALUES ($1, 'siding', 'no')`, [job]), /check/i);

      // A template line can point at a family too.
      const { createPrismaTemplateStore } = await import("../src/lib/estimating/template-prisma-store.ts");
      const t = await createPrismaTemplateStore(getDb()).create({
        name: "Highlander", division: "roofing", tiered: false, notes: null, ballparkDefault: false, ownerId: null, createdBy: adm, source: null,
        lines: [{ tier: null, sortOrder: 10, enabled: true, kind: "material", productId: null, familyId: fam.id, description: null, unit: null, unitCostCents: null, qtyMode: "fixed", auto: null, fixedQty: 30 }],
      });
      assert.deepEqual(t.lines.map((l) => [l.familyId, l.productId]), [[fam.id, null]]);
    } finally {
      await (g.__aaDb as { $disconnect(): Promise<void> } | undefined)?.$disconnect();
      g.__aaDb = prevDb as never;
      if (prevUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevUrl;
    }
  });
});
