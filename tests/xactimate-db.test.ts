// Migration 030 and the Prisma Xactimate store against a real Postgres. Needs TEST_DATABASE_URL; skipped without it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { loadMigrations, runMigrations } from "../src/lib/migrate/runner.ts";
import type { AuthUser } from "../src/lib/auth/store.ts";
import { fakeXactimatePdf, lineRcv, SAMPLE_FAKE } from "./helpers/xactimate-pdf.ts";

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

test("migration 030: carrier lines allowed on scope items, sections seeded, supplements linked; safe to re-run", { skip }, async () => {
  await withDb(async (c) => {
    await runMigrations(c, all);
    const m030 = all.find((m) => m.id === "030_xactimate_import")!;
    await c.query(m030.sql); // re-run
    const trades = (await c.query(`SELECT match_key, division FROM xactimate_section_trades ORDER BY match_key`)).rows;
    assert.deepEqual(trades, [{ match_key: "debris removal", division: "roofing" }, { match_key: "gutters", division: "gutters" }, { match_key: "roof", division: "roofing" }]);
    const def = (await c.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'scope_items_kind_check'`)).rows[0].d as string;
    assert.match(def, /carrier/);
    assert.equal((await c.query(`SELECT column_default FROM information_schema.columns WHERE table_name = 'scopes' AND column_name = 'pricing'`)).rows[0].column_default, "'margin'::text");
  });
});

test("Prisma store: import keeps the PDF, apply writes claim, carrier scopes, mappings and a supplement in one go", { skip }, async () => {
  await withDb(async (c, url) => {
    await runMigrations(c, all);
    const g = globalThis as unknown as { __aaDb?: { $disconnect(): Promise<void> } };
    const prevUrl = process.env.DATABASE_URL, prevDb: unknown = g.__aaDb;
    process.env.DATABASE_URL = url;
    delete g.__aaDb;
    try {
      const estId = (await c.query(`INSERT INTO users (full_name, email, role) VALUES ('Pat Estimator', 'pat@x.test', 'estimator') RETURNING id`)).rows[0].id as string;
      const cust = (await c.query(`INSERT INTO customers (first_name, last_name) VALUES ('Test', 'Customer') RETURNING id`)).rows[0].id;
      const prop = (await c.query(`INSERT INTO properties (customer_id, street, city, zip, market) VALUES ($1, '123 Test St', 'Town', '65775', (enum_range(NULL::market))[1]) RETURNING id`, [cust])).rows[0].id;
      const job = (await c.query(`INSERT INTO jobs (property_id, job_type, divisions, source, estimator_id) VALUES ($1, 'insurance', '{roofing,gutters}', (enum_range(NULL::lead_source))[1], $2) RETURNING id`, [prop, estId])).rows[0].id as string;
      const shingle = (await c.query(`INSERT INTO products (pruett_sku, name, unit, retail_cents, cost_cents) VALUES ('SHG', 'Shingle', 'bundle', 4000, 3500) RETURNING id`)).rows[0].id as string;

      const { getDb } = await import("../src/lib/db.ts");
      const { createPrismaXactimateStore } = await import("../src/lib/xactimate/prisma-store.ts");
      const { createPrismaScopeStore } = await import("../src/lib/scopes/prisma-store.ts");
      const { importEstimate, applyEstimate, loadReview } = await import("../src/lib/xactimate/service.ts");
      const { matchKey } = await import("../src/lib/xactimate/mapping.ts");
      const store = createPrismaXactimateStore(getDb());
      const d = { store, clearSelectionIfSelected: async () => {}, audit: async () => {} };
      const me: AuthUser = { id: estId, fullName: "Pat", email: "pat@x.test", role: "estimator", active: true };

      const pdf = await fakeXactimatePdf(SAMPLE_FAKE);
      const e = await importEstimate(d, me, { jobId: job, fileName: "claim.pdf", bytes: pdf });
      assert.equal(e.revision, 1);
      assert.equal(e.lines.length, 7);
      assert.deepEqual(Buffer.from((await store.getPdf(job, e.id))!), Buffer.from(pdf));
      const doc = (await c.query(`SELECT kind, file_url FROM documents WHERE job_id = $1`, [job])).rows;
      assert.deepEqual(doc, [{ kind: "xactimate", file_url: `/api/jobs/${job}/xactimate/${e.id}/pdf` }]);

      const review = await loadReview(d, me, job, e.id);
      assert.equal(review.check.summaryMismatches.length, 0);
      const input = {
        estimateName: e.estimateName!, claimNumber: e.claimNumber, summary: e.summary, acknowledgeMismatches: false, replaceHandBuilt: false,
        lines: e.lines.map((l) => ({ lineNo: l.lineNo, section: l.section, description: l.description, quantity: l.quantity!, unit: l.unit!, unitPriceCents: l.unitPriceCents!, taxCents: l.taxCents!, opCents: l.opCents!, rcvCents: l.rcvCents!, depreciationCents: l.depreciationCents!, acvCents: l.acvCents!, note: l.note })),
        mappings: [...new Set(e.lines.map((l) => l.description))].map((desc) => ({
          matchKey: matchKey(desc),
          items: desc.startsWith("Laminated") ? [{ kind: "material" as const, productId: shingle, factor: 3 }] : [],
          noCost: !desc.startsWith("Laminated"),
        })),
        sectionTrades: review.sections.map((s) => ({ matchKey: s.matchKey, division: s.division })),
      };
      await applyEstimate(d, me, job, e.id, input);
      const rcv = SAMPLE_FAKE.sections.flatMap((s) => s.lines).reduce((s, l) => s + lineRcv(l), 0);
      const claim = (await c.query(`SELECT rcv_cents, acv_cents, depreciation_cents, deductible_cents, claim_number FROM insurance_claims WHERE job_id = $1`, [job])).rows[0];
      assert.equal(Number(claim.rcv_cents), rcv);
      assert.equal(Number(claim.deductible_cents), 100_000);
      assert.equal(claim.claim_number, "TEST-0001");

      const scopes = await createPrismaScopeStore(getDb()).listScopes(job);
      assert.deepEqual(scopes.map((s) => [s.division, s.tier, s.pricing]).sort(), [["gutters", "good", "carrier"], ["roofing", "good", "carrier"]]);
      assert.equal(scopes.reduce((s, x) => s + x.saleCents, 0), rcv, "sale = RCV");
      assert.equal(scopes.reduce((s, x) => s + x.costCents, 0), 82 * 3_500, "cost = mapped (82 bundles)");
      const roof = scopes.find((s) => s.division === "roofing")!;
      assert.ok(roof.items.some((i) => i.kind === "carrier" && i.description === "Laminated - comp. shingle rfg. - w/out felt (Incl. 10% waste)"));
      assert.ok(roof.items.every((i) => (i.kind === "carrier" ? i.unitCostCents === 0 : i.unitPriceCents === 0)));
      assert.equal((await store.listMappings()).length, 7);

      // A revision: one line changed -> a supplement row with the RCV difference.
      const revised = { ...SAMPLE_FAKE, sections: [{ ...SAMPLE_FAKE.sections[0], lines: SAMPLE_FAKE.sections[0].lines.map((l, i) => (i === 3 ? { ...l, quantity: 230 } : l)) }, ...SAMPLE_FAKE.sections.slice(1)] };
      const e2 = await importEstimate(d, me, { jobId: job, fileName: "claim2.pdf", bytes: await fakeXactimatePdf(revised) });
      assert.equal(e2.revision, 2);
      const r2 = await loadReview(d, me, job, e2.id);
      assert.ok(r2.suggestions.every((s) => s.mapping), "remembered");
      await applyEstimate(d, me, job, e2.id, { ...input, lines: e2.lines.map((l) => ({ lineNo: l.lineNo, section: l.section, description: l.description, quantity: l.quantity!, unit: l.unit!, unitPriceCents: l.unitPriceCents!, taxCents: l.taxCents!, opCents: l.opCents!, rcvCents: l.rcvCents!, depreciationCents: l.depreciationCents!, acvCents: l.acvCents!, note: l.note })), summary: e2.summary, mappings: [] });
      const sup = (await c.query(`SELECT amount_cents, status, estimate_id, diff FROM supplements WHERE job_id = $1`, [job])).rows;
      assert.equal(sup.length, 1);
      assert.equal(Number(sup[0].amount_cents), Math.round((230 - 212.4) * 331));
      assert.equal(sup[0].estimate_id, e2.id);
      assert.equal(sup[0].diff.changed.length, 1);
      await assert.rejects(applyEstimate(d, me, job, e2.id, input), /already applied/);
    } finally {
      await (g.__aaDb as { $disconnect(): Promise<void> } | undefined)?.$disconnect();
      g.__aaDb = prevDb as never;
      if (prevUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevUrl;
    }
  });
});
