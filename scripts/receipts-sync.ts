// Receipt agent: one pass over the billing mailbox. Runs every 15 minutes as its own Railway cron service
// (railway.receipts.json, through `npm run cron:receipts`) and by hand:
//
//   node --experimental-strip-types scripts/receipts-sync.ts             (up to 25 messages)
//   node --experimental-strip-types scripts/receipts-sync.ts --limit 5
//
// Needs DATABASE_URL, GMAIL_MAILBOX, GMAIL_SERVICE_ACCOUNT_KEY and ANTHROPIC_API_KEY. When the Gmail or Claude settings
// are missing the agent is off: this logs why and exits 0. Exits 1 when the pass fails so Railway shows it as failed.
// It never deletes, sends or forwards mail; it only reads and adds CRM/ labels.
import { getDb } from "../src/lib/db.ts";
import { runReceiptAgent } from "../src/lib/costs/agent.ts";
import { agentOffReason, realAgentDeps } from "../src/lib/costs/agent-index.ts";

const i = process.argv.indexOf("--limit");
const limit = i > 0 ? Math.max(1, Math.min(100, Number(process.argv[i + 1]) || 25)) : 25;

const off = agentOffReason();
const deps = off ? null : realAgentDeps();
if (!deps) {
  console.log(`receipt agent: ${off ?? "not set up"}; nothing to do`);
  process.exit(0);
}

let code = 0;
try {
  const r = await runReceiptAgent(deps, { trigger: "cron", userId: null, limit });
  if (r.status === "busy") console.log("receipt agent: another pass is running; skipped");
  else {
    const c = r.counts;
    console.log(`receipt agent: ${r.status}; ${c.messages} messages, ${c.applied} applied, ${c.needsReview} to review, ${c.notReceipts} not receipts, ${c.duplicates} duplicates, ${c.errors} errors`);
    if (r.status === "error") code = 1;
  }
} catch (e) {
  console.error("receipt agent: could not run", e instanceof Error ? e.message : e);
  code = 1;
} finally {
  await getDb().$disconnect().catch(() => undefined);
}
process.exit(code);
