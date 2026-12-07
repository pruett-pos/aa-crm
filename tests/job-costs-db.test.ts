// Session 15 against a real Postgres (needs TEST_DATABASE_URL): migration 033, the invoice unique index, the Prisma
// stores, the agent's run lock, and one agent pass with a fake Gmail and extractor. Made-up data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { loadMigrations, runMigrations } from "../src/lib/migrate/runner.ts";

const adminUrl = process.env.TEST_DATABASE_URL;
const skip = adminUrl ? false : "TEST_DATABASE_URL is not set";

test("real database: job costs, receipts, the bill outbox and the receipt agent", { skip }, async () => {
  const name = `aacrm_test_${randomBytes(4).toString("hex")}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(adminUrl!);
  u.pathname = `/${name}`;
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  const q = async (sql: string, args: unknown[] = []) => (await c.query(sql, args)).rows;
  const g = globalThis as unknown as { __aaDb?: { $disconnect(): Promise<void> } };
  const prevUrl = process.env.DATABASE_URL, prevDb = g.__aaDb;
  try {
    await runMigrations(c, loadMigrations(new URL("../db", import.meta.url).pathname));
    // Running the migrations again changes nothing.
    await runMigrations(c, loadMigrations(new URL("../db", import.meta.url).pathname));

    const boss = (await q(`INSERT INTO users (full_name, email, role) VALUES ('Boss', 'boss@x.test', 'admin') RETURNING id`))[0].id as string;
    const est = (await q(`INSERT INTO users (full_name, email, role) VALUES ('Est', 'est@x.test', 'estimator') RETURNING id`))[0].id as string;
    const cust = (await q(`INSERT INTO customers (first_name, last_name) VALUES ('Test', 'Customer') RETURNING id`))[0].id as string;
    const mkJob = async (street: string, divisions: string, po: string | null) => {
      const prop = (await q(`INSERT INTO properties (customer_id, street, city, zip, market) VALUES ($1, $2, 'Testville', '70000', (enum_range(NULL::market))[1]) RETURNING id`, [cust, street]))[0].id;
      return (await q(`INSERT INTO jobs (property_id, job_type, divisions, source, estimator_id, stage, po_reference, contract_cents) VALUES ($1, 'retail', $2, (enum_range(NULL::lead_source))[1], $3, 'contract_signed', $4, 2000000) RETURNING id, job_number`, [prop, divisions, est, po]))[0] as { id: string; job_number: number };
    };
    const j1 = await mkJob("123 Test St", "{roofing}", "PO-77");
    const j2 = await mkJob("456 Test Ave", "{roofing,gutters}", null);
    const scope = (await q(`INSERT INTO scopes (job_id, division, tier, title, selected) VALUES ($1, 'roofing', 'good', 'Test roof', true) RETURNING id`, [j1.id]))[0].id;
    const shingle = (await q(`INSERT INTO products (pruett_sku, name, unit, retail_cents, cost_cents, source) VALUES ('TEST-SH', 'Test shingle', 'sq', 15000, 10000, 'pruett') RETURNING id`))[0].id;
    await q(`INSERT INTO scope_items (scope_id, kind, product_id, description, quantity, unit_cost_cents, unit_price_cents) VALUES ($1, 'material', $2, 'Shingles', 20.5, 10000, 15000)`, [scope, shingle]);
    await q(`INSERT INTO scope_items (scope_id, kind, description, quantity, unit_cost_cents, unit_price_cents) VALUES ($1, 'labor', 'Tear off', 20, 5000, 8000)`, [scope]);

    // The unique key: one supplier's invoice number, whatever its case and spaces.
    await q(`INSERT INTO cost_receipts (supplier, supplier_name, invoice_number, subtotal_cents, tax_cents, total_cents, source, status) VALUES ('srs', 'Fake Supply', 'INV 100', 100, 0, 100, 'manual', 'needs_review')`);
    await assert.rejects(q(`INSERT INTO cost_receipts (supplier, supplier_name, invoice_number, subtotal_cents, tax_cents, total_cents, source, status) VALUES ('srs', 'Fake Supply', 'inv100', 100, 0, 100, 'manual', 'needs_review')`), /cost_receipts_invoice_key/);
    await q(`DELETE FROM cost_receipts`);

    process.env.DATABASE_URL = u.toString();
    delete g.__aaDb;
    const { getDb } = await import("../src/lib/db.ts");
    const { createPrismaCostStore } = await import("../src/lib/costs/prisma-store.ts");
    const { createPrismaAgentStore } = await import("../src/lib/costs/agent-prisma-store.ts");
    const { addCost, costView, voidReceipt, applyReceipt } = await import("../src/lib/costs/logic.ts");
    const { runReceiptAgent } = await import("../src/lib/costs/agent.ts");
    const { auditCosts } = await import("../src/lib/costs/index.ts");
    const costs = createPrismaCostStore(getDb());
    const agent = createPrismaAgentStore(getDb());
    const actor = { id: boss, role: "admin" as const, email: "boss@x.test" };
    const fields = (n: string) => ({
      supplier: "srs" as const, supplierName: "Fake Supply", invoiceNumber: n, invoiceDate: "2026-12-04", poNumber: null, jobReference: null,
      shipTo: "123 Test St, Testville 70000", customerName: "Test Customer", subtotalCents: 100000, taxCents: 9500, totalCents: 109500, kindHint: "material" as const,
    });

    // By hand, with a file; the duplicate is refused; the view sums planned scope lines and the actual cost.
    const pdf = { data: new TextEncoder().encode("%PDF-1.4 fake"), mime: "application/pdf", name: "inv.pdf" };
    const { receiptId } = await addCost(costs, actor, j1.id, { fields: fields("INV-1"), division: "roofing", kind: "material", file: pdf }, auditCosts);
    await assert.rejects(addCost(costs, actor, j2.id, { fields: fields("inv - 1"), division: "roofing", kind: "material", file: null }, auditCosts), /already in the CRM/);
    const v = await costView(costs, actor, j1.id);
    assert.deepEqual(v.trades[0].planned, { materialCents: 205000, laborCents: 100000, otherCents: 0, totalCents: 305000 });
    assert.equal(v.totals.actualCents, 109500);
    assert.equal(new TextDecoder().decode((await costs.receiptFile(receiptId))!.data), "%PDF-1.4 fake");
    assert.equal((await q(`SELECT status FROM job_cost_bills WHERE receipt_id = $1`, [receiptId]))[0].status, "waiting_for_quickbooks");
    assert.equal((await q(`SELECT action FROM audit_log WHERE action = 'cost.created'`)).length, 1);

    // Void with a bill already in QuickBooks: flagged for accounting.
    await q(`UPDATE job_cost_bills SET qbo_bill_id = 'B-1', status = 'done' WHERE receipt_id = $1`, [receiptId]);
    assert.deepEqual(await voidReceipt(costs, actor, receiptId, "entered twice", auditCosts), { billFlagged: true });
    assert.equal((await costs.bills(["void_needed"])).length, 1);
    assert.equal((await costView(costs, actor, j1.id)).totals.actualCents, 0);

    assert.deepEqual([...(await agent.skuDivisions(j1.id, ["test-sh", "NOPE"])).entries()], [["TEST-SH", ["roofing"]]]);
    assert.deepEqual((await agent.candidates()).map((x) => x.poReference).sort(), ["PO-77", null].sort());

    // The run lock: a second pass can't start while one runs.
    const run1 = await agent.startRun("manual", boss, new Date());
    assert.ok(run1);
    assert.equal(await agent.startRun("cron", null, new Date()), null);
    await agent.finishRun(run1!, "ok", { messages: 0, applied: 0, needsReview: 0, notReceipts: 0, duplicates: 0, errors: 0 }, null, new Date());

    // One agent pass: a sure PO match is applied; one for the two-trade job waits for review.
    const ext = (po: string, n: string) => ({
      is_receipt: true, supplier: "srs" as const, supplier_name: "Fake Supply", invoice_number: n, invoice_date: "2026-12-05", po_number: po,
      job_reference: null, ship_to: null, customer_name: null, subtotal_cents: 1000, tax_cents: 95, total_cents: 1095, kind: "material" as const,
      lines: [], contains_instructions: false, notes: "",
    });
    const labels: string[] = [];
    const mail = {
      listUnprocessed: async () => [{ id: "m1" }, { id: "m2" }],
      getMessage: async (id: string) => ({ id, from: "b@fake.test", subject: id, date: "", receivedAt: new Date(), text: "invoice", attachments: [] }),
      getAttachment: async () => new Uint8Array(),
      ensureLabels: async () => ({ applied: "L1", review: "L2", notReceipt: "L3" }),
      addLabel: async (id: string, l: string) => { labels.push(`${id}:${l}`); },
    };
    const extract = async (e: { subject: string }) => ({ ok: true as const, model: "fake", data: e.subject === "m1" ? ext("PO-77", "A-1") : ext(`Job ${j2.job_number}`, "A-2") });
    const r = await runReceiptAgent({ mail, extract, costs, agent, audit: auditCosts }, { trigger: "manual", userId: boss, limit: 10 });
    assert.equal(r.status, "ok");
    assert.deepEqual([r.counts.applied, r.counts.needsReview], [1, 1]);
    assert.deepEqual(labels, ["m1:L1", "m2:L2"]);
    assert.deepEqual((await q(`SELECT message_id, outcome, label_applied, attempts FROM receipt_emails ORDER BY message_id`)).map((x) => [x.message_id, x.outcome, x.label_applied, x.attempts]),
      [["m1", "applied", "applied", 1], ["m2", "needs_review", "review", 1]]);
    const agentCost = (await q(`SELECT applied_by, total_cents FROM job_costs WHERE job_id = $1 AND status = 'applied'`, [j1.id]))[0];
    assert.deepEqual([agentCost.applied_by, Number(agentCost.total_cents)], [null, 1095]);
    const audit = (await q(`SELECT actor_id, summary FROM audit_log WHERE action = 'cost.applied'`))[0];
    assert.equal(audit.actor_id, null);
    assert.match(audit.summary, /Receipt agent applied Fake Supply invoice A-1/);

    // A second pass reads nothing again.
    const again = await runReceiptAgent({ mail, extract, costs, agent, audit: auditCosts }, { trigger: "cron", userId: null, limit: 10 });
    assert.ok(again.status !== "busy" && again.counts.messages === 0);

    // The waiting one: summaries for the badge, then a reviewer applies it to the right trade.
    const [waiting] = await costs.reviewSummaries();
    assert.equal(waiting.invoiceNumber, "A-2");
    assert.equal(waiting.suggestedDivision, null);
    const full = (await costs.receipt(waiting.id))!;
    assert.equal(full.suggestions[0].jobNumber, j2.job_number);
    await applyReceipt(costs, actor, waiting.id, { parts: [{ jobId: j2.id, division: "gutters", kind: "material", totalCents: 1095 }] }, auditCosts);
    assert.equal((await costView(costs, actor, j2.id)).trades.find((t) => t.division === "gutters")!.actualCents, 1095);
    assert.equal((await costs.reviewSummaries()).length, 0);
    assert.equal((await agent.latestRun())!.trigger, "cron");
  } finally {
    await g.__aaDb?.$disconnect();
    g.__aaDb = prevDb as never;
    if (prevUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevUrl;
    await c.end();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
});
