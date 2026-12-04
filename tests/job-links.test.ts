// Every link to a job from outside the job's own pages goes to the overview, /jobs/[jobId]. The sub-pages (scope,
// contract, production, payments, closeout) are reached from there as tabs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const APP = new URL("../src/app", import.meta.url).pathname;
const JOB_PAGES = join(APP, "jobs", "[jobId]");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return p === join(APP, "api") || p === JOB_PAGES ? [] : files(p);
    return /\.tsx$/.test(n) ? [p] : [];
  });
}

test("no screen outside a job's own pages links straight to one of its sub-pages", () => {
  const bad: string[] = [];
  for (const f of files(APP)) {
    const src = readFileSync(f, "utf8");
    if (/\/jobs\/\$\{[^}]+\}\/(scope|contract|production|payments|closeout|workorders)/.test(src)) bad.push(relative(APP, f));
    if (/href="\/jobs\/[^"]+\/(scope|contract|production|payments|closeout)/.test(src)) bad.push(relative(APP, f));
  }
  assert.deepEqual(bad, []);
});

test("the overview page exists", () => {
  assert.ok(statSync(join(JOB_PAGES, "page.tsx")).isFile());
});
