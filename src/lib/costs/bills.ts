// The QuickBooks bill outbox. Each receipt with an applied cost has one job_cost_bills row; this turns those rows into
// QuickBooks bills through a BillClient, and voids a bill when its cost is voided in the CRM.
//
// The QuickBooks connection is PR #4, not merged yet, so there is no real BillClient: runBillQueue(store, null) leaves
// every row "waiting_for_quickbooks", and the Costs tab and the office Receipts queue say so. When PR #4 lands, a
// BillClient adapter over its QboClient and qbo_links goes in src/integrations/quickbooks/, and a cron calls
// runBillQueue with it.
//
// Never twice: a row that already has a qbo_bill_id is never sent again, and the create call carries the row's fixed
// RequestId so QuickBooks itself drops a retried create that had in fact gone through.
import type { BillRow, CostKind, CostStore } from "./types.ts";

export type BillLine = { amountCents: number; accountName: string; customerId: string; description: string };
export interface BillClient {
  findVendor(name: string): Promise<string | null>;
  createVendor(name: string): Promise<string>;
  /** Creates the bill and returns its QuickBooks id. `requestId` makes a retried create safe. */
  createBill(b: { requestId: string; vendorId: string; txnDate: string | null; docNumber: string; lines: BillLine[] }): Promise<string>;
  attachFile(billId: string, file: { data: Uint8Array; mime: string; name: string }): Promise<void>;
  voidBill(billId: string): Promise<void>;
}

export const MAX_BILL_ATTEMPTS = 5;
export type BillRunCounts = { created: number; voided: number; failed: number; waiting: number; skipped: number };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** The bill's lines: one per applied part, to the expense account set for its kind. Null names the missing account. */
export function billLines(b: BillRow, accounts: Partial<Record<CostKind, string>>): { lines: BillLine[] } | { missing: CostKind } {
  const lines: BillLine[] = [];
  for (const p of b.parts.filter((x) => x.status === "applied")) {
    const accountName = accounts[p.kind];
    if (!accountName) return { missing: p.kind };
    lines.push({ amountCents: p.totalCents, accountName, customerId: p.customerId, description: `${b.supplierName} invoice ${b.invoiceNumber} (${p.division})` });
  }
  return { lines };
}

export async function runBillQueue(store: CostStore, client: BillClient | null): Promise<BillRunCounts> {
  const counts: BillRunCounts = { created: 0, voided: 0, failed: 0, waiting: 0, skipped: 0 };
  if (!client) {
    counts.waiting = (await store.bills(["waiting_for_quickbooks", "pending", "failed"])).length;
    return counts;
  }
  const accounts = await store.costAccounts();
  const vendors = new Map<string, string>();

  for (const b of await store.bills(["waiting_for_quickbooks", "pending", "failed"])) {
    if (b.qboBillId) { await store.updateBill(b.receiptId, { status: "done", lastError: null }); counts.skipped++; continue; }
    if (b.status === "failed" && b.attempts >= MAX_BILL_ATTEMPTS) { counts.skipped++; continue; }
    if (!b.parts.some((p) => p.status === "applied")) { await store.updateBill(b.receiptId, { status: "voided", lastError: null }); counts.skipped++; continue; }
    const built = billLines(b, accounts);
    if ("missing" in built) {
      await store.updateBill(b.receiptId, { status: "failed", lastError: `No QuickBooks expense account is set for ${built.missing} (Settings > Costs)`, attemptsDelta: 1 });
      counts.failed++;
      continue;
    }
    try {
      await store.updateBill(b.receiptId, { status: "pending" });
      let vendorId = vendors.get(b.supplierName);
      if (!vendorId) {
        vendorId = (await client.findVendor(b.supplierName)) ?? (await client.createVendor(b.supplierName));
        vendors.set(b.supplierName, vendorId);
      }
      const billId = await client.createBill({ requestId: b.requestId, vendorId, txnDate: b.invoiceDate, docNumber: b.invoiceNumber, lines: built.lines });
      await store.updateBill(b.receiptId, { status: "done", qboBillId: billId, lastError: null });
      counts.created++;
      if (b.file) {
        // The bill exists either way; a failed attachment is noted but never makes a second bill.
        await client.attachFile(billId, b.file).catch((e) => store.updateBill(b.receiptId, { status: "done", lastError: `Bill created; the receipt file was not attached: ${errText(e)}` }));
      }
    } catch (e) {
      await store.updateBill(b.receiptId, { status: "failed", lastError: errText(e), attemptsDelta: 1 });
      counts.failed++;
    }
  }

  // A cost voided in the CRM whose bill is in QuickBooks: void the bill. If that fails it stays "void_needed" and shows
  // in the office Receipts queue with the reason, never silently.
  for (const b of await store.bills(["void_needed"])) {
    if (!b.qboBillId) { await store.updateBill(b.receiptId, { status: "voided", lastError: null }); counts.voided++; continue; }
    try {
      await client.voidBill(b.qboBillId);
      await store.updateBill(b.receiptId, { status: "voided", lastError: null });
      counts.voided++;
    } catch (e) {
      await store.updateBill(b.receiptId, { status: "void_needed", lastError: errText(e), attemptsDelta: 1 });
      counts.failed++;
    }
  }
  return counts;
}
