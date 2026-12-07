// Session 15: the QuickBooks bill outbox with a fake BillClient. QuickBooks (PR #4) is not connected yet, so the real
// run passes no client and every bill waits. Never two bills for one receipt; voids are never silent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_BILL_ATTEMPTS, billLines, runBillQueue, type BillClient } from "../src/lib/costs/bills.ts";
import { MemoryCostStore } from "../src/lib/costs/memory-store.ts";
import { addCost, voidReceipt, type Audit } from "../src/lib/costs/logic.ts";
import type { CostActor, ReceiptFields } from "../src/lib/costs/types.ts";

const admin: CostActor = { id: "admin", role: "admin", email: "admin@example.test" };
const audit: Audit = async () => {};
const fields = (n: string): ReceiptFields => ({
  supplier: "abc", supplierName: "Fake Supply", invoiceNumber: n, invoiceDate: "2026-12-04", poNumber: null, jobReference: null,
  shipTo: "123 Test St", customerName: "Test Customer", subtotalCents: 1000, taxCents: 95, totalCents: 1095, kindHint: "material",
});

class FakeQbo implements BillClient {
  calls: string[] = [];
  vendors = new Map<string, string>([["Known Supply", "V-known"]]);
  failCreate = false;
  failVoid = false;
  failAttach = false;
  async findVendor(name: string) { this.calls.push(`findVendor:${name}`); return this.vendors.get(name) ?? null; }
  async createVendor(name: string) { this.calls.push(`createVendor:${name}`); const id = `V-${this.vendors.size}`; this.vendors.set(name, id); return id; }
  async createBill(b: Parameters<BillClient["createBill"]>[0]) {
    this.calls.push(`createBill:${b.docNumber}:${b.requestId}:${b.lines.map((l) => `${l.accountName}=${l.amountCents}@${l.customerId}`).join(",")}`);
    if (this.failCreate) throw new Error("QuickBooks 500");
    return `B-${b.docNumber}`;
  }
  async attachFile(id: string) { this.calls.push(`attach:${id}`); if (this.failAttach) throw new Error("too big"); }
  async voidBill(id: string) { this.calls.push(`void:${id}`); if (this.failVoid) throw new Error("period closed"); }
}

async function setup(n = 1) {
  const store = new MemoryCostStore();
  store.jobs.set("j1", { id: "j1", jobNumber: 1, stage: "production_scheduled", divisions: ["roofing"], estimatorId: null, productionManagerId: null, contractCents: 100000, customerId: "cust-1" });
  store.accounts = { material: "Job Materials" };
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    ids.push((await addCost(store, admin, "j1", { fields: fields(`INV-${i}`), division: "roofing", kind: "material", file: { data: new Uint8Array([37, 80]), mime: "application/pdf", name: "r.pdf" } }, audit)).receiptId);
  }
  return { store, ids };
}

test("without QuickBooks every bill waits, and nothing is sent", async () => {
  const { store, ids } = await setup(2);
  const c = await runBillQueue(store, null);
  assert.equal(c.waiting, 2);
  for (const id of ids) assert.equal(store.billRows.get(id)!.status, "waiting_for_quickbooks");
});

test("each receipt becomes one bill, vendor found or created, account by kind, customer on the line, file attached", async () => {
  const { store, ids } = await setup(2);
  const qbo = new FakeQbo();
  const c = await runBillQueue(store, qbo);
  assert.equal(c.created, 2);
  assert.deepEqual(qbo.calls.filter((x) => x.startsWith("findVendor") || x.startsWith("createVendor")), ["findVendor:Fake Supply", "createVendor:Fake Supply"], "looked up once per run");
  const create = qbo.calls.find((x) => x.startsWith("createBill:INV-0"))!;
  assert.match(create, /Job Materials=1095@cust-1/);
  assert.ok(create.includes(store.billRows.get(ids[0])!.requestId), "the row's fixed RequestId");
  assert.ok(qbo.calls.includes("attach:B-INV-0"));
  assert.equal(store.billRows.get(ids[0])!.qboBillId, "B-INV-0");

  qbo.calls = [];
  await runBillQueue(store, qbo);
  assert.deepEqual(qbo.calls, [], "a second run creates nothing");
  qbo.vendors.set("Fake Supply", "V-x");
  assert.equal(c.failed, 0);
});

test("a row that somehow already has a bill id is marked done, never sent again", async () => {
  const { store, ids } = await setup();
  Object.assign(store.billRows.get(ids[0])!, { status: "failed", qboBillId: "B-old" });
  const qbo = new FakeQbo();
  await runBillQueue(store, qbo);
  assert.ok(!qbo.calls.some((x) => x.startsWith("createBill")));
  assert.equal(store.billRows.get(ids[0])!.status, "done");
});

test("failures: retried with the same RequestId up to the limit; a missing account is a clear error", async () => {
  const { store, ids } = await setup();
  const qbo = new FakeQbo();
  qbo.failCreate = true;
  for (let i = 0; i < MAX_BILL_ATTEMPTS + 2; i++) await runBillQueue(store, qbo);
  const b = store.billRows.get(ids[0])!;
  assert.equal(b.status, "failed");
  assert.equal(b.attempts, MAX_BILL_ATTEMPTS, "stops after the limit");
  assert.equal(new Set(qbo.calls.filter((x) => x.startsWith("createBill")).map((x) => x.split(":")[2])).size, 1, "same RequestId each time");

  const s2 = await setup();
  s2.store.accounts = {};
  await runBillQueue(s2.store, new FakeQbo());
  assert.match(s2.store.billRows.get(s2.ids[0])!.lastError ?? "", /No QuickBooks expense account is set for material/);
  assert.ok("missing" in billLines((await s2.store.bills(["failed"]))[0], {}));
});

test("a failed attachment never makes a second bill", async () => {
  const { store, ids } = await setup();
  const qbo = new FakeQbo();
  qbo.failAttach = true;
  await runBillQueue(store, qbo);
  await runBillQueue(store, qbo);
  assert.equal(qbo.calls.filter((x) => x.startsWith("createBill")).length, 1);
  assert.equal(store.billRows.get(ids[0])!.status, "done");
  assert.match(store.billRows.get(ids[0])!.lastError ?? "", /not attached/);
});

test("voiding: before QuickBooks nothing to undo; after, the bill is voided, or stays flagged for accounting with the reason", async () => {
  const before = await setup();
  await voidReceipt(before.store, admin, before.ids[0], "test entry", audit);
  assert.equal(before.store.billRows.get(before.ids[0])!.status, "voided");

  const { store, ids } = await setup(2);
  const qbo = new FakeQbo();
  await runBillQueue(store, qbo);
  assert.deepEqual((await voidReceipt(store, admin, ids[0], "entered twice", audit)), { billFlagged: true });
  assert.deepEqual((await voidReceipt(store, admin, ids[1], "wrong job", audit)), { billFlagged: true });
  qbo.failVoid = true;
  await runBillQueue(store, qbo);
  assert.equal(store.billRows.get(ids[0])!.status, "void_needed");
  assert.match(store.billRows.get(ids[0])!.lastError ?? "", /period closed/);
  assert.equal((await store.bills(["void_needed"])).length, 2, "both still show in the office Receipts queue");
  qbo.failVoid = false;
  await runBillQueue(store, qbo);
  assert.ok(qbo.calls.includes("void:B-INV-0") && qbo.calls.includes("void:B-INV-1"));
  assert.equal(store.billRows.get(ids[0])!.status, "voided");

  const waiting = await setup();
  assert.equal((await runBillQueue(waiting.store, null)).waiting, 1);
});
