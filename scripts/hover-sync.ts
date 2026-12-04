// Retry tool: create or link Hover jobs for booked roofing jobs that don't have one yet (failed, or booked before Hover
// was connected). Meant to run on a schedule (Railway cron) and by hand.
//
// DRY RUN by default: it only lists the jobs it would send. Nothing is created in Hover until you add --apply.
// It only ever creates a free "capture only" shell job: it never orders a paid deliverable.
//
//   node --env-file=.env --experimental-strip-types scripts/hover-sync.ts                  (dry run)
//   node --env-file=.env --experimental-strip-types scripts/hover-sync.ts --apply          (do it)
//   node --env-file=.env --experimental-strip-types scripts/hover-sync.ts --apply --limit 10
//
import { getDb } from "../src/lib/db.ts";
import { getHoverClient, getHoverLinkStore, hoverEnsureDeps } from "../src/lib/hover/index.ts";
import { ensureHoverJob } from "../src/lib/hover/link.ts";
import { MAX_ATTEMPTS } from "../src/lib/companycam/logic.ts";

const apply = process.argv.includes("--apply");
const li = process.argv.indexOf("--limit");
const limit = li >= 0 ? Math.max(1, Math.min(500, Number(process.argv[li + 1]) || 25)) : 25;

if (!getHoverClient()) {
  console.log("Hover is not connected: its credentials are not set. Nothing to do.");
  process.exit(0);
}

const jobs = await getHoverLinkStore().listNeedingSync(limit, new Date(), MAX_ATTEMPTS);
console.log(`${jobs.length} job(s) need a Hover job${apply ? "" : " (dry run; add --apply to send)"}`);

const tally: Record<string, number> = {};
if (!apply) {
  for (const job of jobs) console.log(`  would sync job ${job.jobNumber}`);
} else {
  const deps = await hoverEnsureDeps();
  if (!deps) {
    console.log("Hover is not connected. Nothing to do.");
  } else {
    for (const job of jobs) {
      const r = await ensureHoverJob(deps, job.id);
      const key = r.status === "error" ? `error:${r.kind}` : r.status === "skipped" ? `skipped:${r.reason}` : r.status;
      tally[key] = (tally[key] ?? 0) + 1;
      console.log(`  job ${job.jobNumber}: ${key}`);
      if (r.status === "error" && r.kind === "auth") {
        console.error("Stopping: Hover rejected the connection. Reconnect Hover in the app, then run again.");
        process.exitCode = 1;
        break;
      }
      await new Promise((res) => setTimeout(res, 300));
    }
    console.log(JSON.stringify(tally));
  }
}
await getDb().$disconnect();
