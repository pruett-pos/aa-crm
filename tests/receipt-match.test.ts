// Session 15: which job a supplier receipt belongs to, and when the agent may apply it without a person.
// Fixtures are made up: "Test Customer" and "123 Test St", never real customers or receipts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTO_APPLY_MIN, SCORE, addressMatches, decide, jobNumbersIn, rankJobs, scoreJob, toSuggestions, type JobCandidate, type ReceiptKeys } from "../src/lib/costs/match.ts";
import { pickDivision } from "../src/lib/costs/division.ts";

const job = (n: number, over: Partial<JobCandidate> = {}): JobCandidate => ({
  jobId: `job-${n}`, jobNumber: n, stage: "production_scheduled", divisions: ["roofing"], poReference: null,
  street: `${n} Test St`, city: "Testville", zip: "70000", lastName: "Customer", customerName: `Test Customer ${n}`, ...over,
});
const keys = (over: Partial<ReceiptKeys> = {}): ReceiptKeys => ({ poNumber: null, jobReference: null, shipTo: null, customerName: null, ...over });
const ok = { totalsOk: true, division: "roofing" as const, containsInstructions: false, hasInvoiceNumber: true };

test("job numbers are read from the PO or job field in the usual ways", () => {
  assert.deepEqual(jobNumbersIn("Job 1234"), [1234]);
  assert.deepEqual(jobNumbersIn("J-1234 roof"), [1234]);
  assert.deepEqual(jobNumbersIn("#77"), [77]);
  assert.deepEqual(jobNumbersIn("1234"), [], "a bare number in the PO field is not taken as a job number");
  assert.deepEqual(jobNumbersIn("1234", true), [1234], "but a job field that is only a number is");
  assert.deepEqual(jobNumbersIn(null), []);
});

test("address: same street and zip (or city when no zip is printed)", () => {
  const j = job(123);
  assert.ok(addressMatches("123 Test Street, Testville, LA 70000", j));
  assert.ok(addressMatches("123 test st testville", j));
  assert.ok(!addressMatches("123 Test St, Testville, LA 70999", j), "another zip");
  assert.ok(!addressMatches("124 Test St, Testville, LA 70000", j), "another house");
  assert.ok(!addressMatches(null, j));
});

test("scores: PO beats job number beats address beats last name with house number beats name alone", () => {
  const j = job(5, { poReference: "PO-77" });
  assert.equal(scoreJob(keys({ poNumber: "po 77" }), j).score, SCORE.po);
  assert.match(scoreJob(keys({ poNumber: "PO-77" }), j).why[0], /PO PO-77 matches job 5/);
  assert.equal(scoreJob(keys({ jobReference: "Job 5" }), j).score, SCORE.jobNumber);
  assert.equal(scoreJob(keys({ shipTo: "5 Test St, Testville 70000" }), j).score, SCORE.address);
  assert.equal(scoreJob(keys({ customerName: "Customer", shipTo: "5 Other Rd, Elsewhere 71111" }), j).score, SCORE.nameAndNumber);
  assert.equal(scoreJob(keys({ customerName: "Customer" }), j).score, SCORE.nameOnly);
  assert.equal(scoreJob(keys({ poNumber: "PO-78" }), j).score, 0);
});

test("one strong match, totals fine, trade known: applied", () => {
  const ranked = rankJobs(keys({ poNumber: "PO-77" }), [job(1, { poReference: "PO-77" }), job(2)]);
  const d = decide({ ranked, ...ok });
  assert.equal(d.apply, true);
  if (d.apply) { assert.equal(d.job.jobNumber, 1); assert.equal(d.division, "roofing"); assert.equal(d.confidence, 100); }
});

test("each reason to wait sends it to review with the best match named", () => {
  const strong = rankJobs(keys({ poNumber: "PO-77" }), [job(1, { poReference: "PO-77" })]);
  const cases: [string, ReturnType<typeof decide>][] = [
    ["no match", decide({ ranked: [], ...ok })],
    ["weak match", decide({ ranked: rankJobs(keys({ customerName: "Customer" }), [job(1)]), ...ok })],
    ["instructions", decide({ ranked: strong, ...ok, containsInstructions: true })],
    ["totals", decide({ ranked: strong, ...ok, totalsOk: false })],
    ["trade", decide({ ranked: strong, ...ok, division: null })],
    ["no invoice number", decide({ ranked: strong, ...ok, hasInvoiceNumber: false })],
  ];
  for (const [name, d] of cases) assert.equal(d.apply, false, name);
  const t = cases[3][1];
  assert.match(t.reason, /don't add up/);
  assert.match(t.reason, /PO PO-77/);
});

test("ambiguous: two jobs at one address, or a PO match with a second fair match, always go to review", () => {
  const sameHouse = [job(1, { street: "123 Test St" }), job(2, { street: "123 Test St" })];
  const d = decide({ ranked: rankJobs(keys({ shipTo: "123 Test St, Testville 70000" }), sameHouse), ...ok });
  assert.equal(d.apply, false);
  assert.match(d.reason, /More than one job/);
  const rival = rankJobs(keys({ poNumber: "PO-1", customerName: "Customer", shipTo: "9 Test St, Testville 70000" }), [job(1, { poReference: "PO-1" }), job(9)]);
  assert.ok(rival[1].score >= 50);
  assert.equal(decide({ ranked: rival, ...ok }).apply, false);
  assert.ok(AUTO_APPLY_MIN === SCORE.address);
});

test("suggestions: the top three with why", () => {
  const ranked = rankJobs(keys({ customerName: "Customer" }), [job(1), job(2), job(3), job(4)]);
  const s = toSuggestions(ranked);
  assert.equal(s.length, 3);
  assert.deepEqual(s.map((x) => x.jobNumber), [4, 3, 2], "ties: newest job first");
  assert.match(s[0].label, /Job 4: Test Customer 4/);
  assert.ok(s[0].why.length > 0);
});

test("division: one trade; else the SKUs when they agree; else unknown", () => {
  const skus = new Map([["SH-1", ["roofing"]], ["GUT-1", ["gutters"]]] as const);
  assert.equal(pickDivision(["siding"], [], new Map()), "siding");
  assert.equal(pickDivision(["roofing", "gutters"], ["sh-1"], skus), "roofing");
  assert.equal(pickDivision(["roofing", "gutters"], ["SH-1", "GUT-1"], skus), null, "mixed");
  assert.equal(pickDivision(["roofing", "gutters"], ["NOPE"], skus), null, "not found");
  assert.equal(pickDivision(["siding", "windows_doors"], ["SH-1"], skus), null, "SKU's trade not on this job");
});
