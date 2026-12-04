import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQuery, scopeFor, searchFor } from "../src/lib/search/logic.ts";
import { createMemorySearchStore, type MemoryJob } from "../src/lib/search/memory-store.ts";

const mk = (n: number, over: Partial<MemoryJob> = {}): MemoryJob => ({
  jobId: `job-${n}`, jobNumber: n, stage: "scope_presented", jobType: "retail", divisions: ["roofing"],
  firstName: "Pat", lastName: n === 101 ? "Smith" : `Name${n}`, phone: `(417) 555-${String(n).padStart(4, "0")}`, phoneDigits: `417555${String(n).padStart(4, "0")}`,
  street: `${n} Oak Street`, city: "West Plains", zip: "65775",
  estimatorId: "est-1", productionManagerId: null, trades: [], ...over,
});
const jobs: MemoryJob[] = [
  mk(101),
  mk(102, { firstName: "Dana", lastName: "Jones", phone: "(417) 555-9999", phoneDigits: "4175559999", street: "9 Elm Road", estimatorId: "est-2" }),
  mk(103, { stage: "in_production", divisions: ["siding"], street: "7 Pine Lane", estimatorId: "est-2",
    trades: [{ division: "siding", status: "in_production", crewLeaderId: "crew-1" }] }),
  mk(104, { stage: "scheduled", street: "5 Birch Court", estimatorId: "est-2",
    trades: [{ division: "roofing", status: "proposed", crewLeaderId: "crew-1" }] }), // not confirmed: crew must not see it
  mk(105, { stage: "inspected", divisions: ["roofing"], street: "3 Ash Way", estimatorId: "est-2" }), // before contract: PM must not see it
];
const store = createMemorySearchStore(jobs, { "pm-roof": ["roofing"], "pm-gutter": ["gutters"] });
const user = (id: string, role: string) => ({ id, role }) as never;
const ids = (h: { jobId: string }[]) => h.map((x) => x.jobId).sort();

test("parseQuery: phone digits, job numbers, words, and too-short input", () => {
  assert.deepEqual(parseQuery("0101"), { tokens: [], phoneDigits: "0101", jobNumber: 101, addressOnly: false });
  assert.equal(parseQuery("123")?.phoneDigits, null);
  assert.equal(parseQuery("123")?.jobNumber, 123);
  assert.equal(parseQuery("(417) 555-0142")?.phoneDigits, "4175550142");
  assert.equal(parseQuery("1-417-555-0142")?.phoneDigits, "4175550142");
  assert.equal(parseQuery("job 104")?.jobNumber, 104);
  assert.equal(parseQuery("#104")?.jobNumber, 104);
  assert.deepEqual(parseQuery("pat oak")?.tokens, ["pat", "oak"]);
  assert.equal(parseQuery("a"), null);
  assert.equal(parseQuery("  "), null);
  assert.equal(parseQuery("--"), null);
  assert.equal(parseQuery("0142", true)?.phoneDigits, null, "crew leaders never match on phone");
});

test("finds by customer name, address, job number and last 4 digits of a phone number", async () => {
  const admin = user("a", "admin");
  assert.deepEqual(ids(await searchFor(store, admin, "smith")), ["job-101"]);
  assert.deepEqual(ids(await searchFor(store, admin, "elm")), ["job-102"]);
  assert.deepEqual(ids(await searchFor(store, admin, "job 104")), ["job-104"]);
  const byPhone = await searchFor(store, admin, "9999");
  assert.deepEqual(ids(byPhone), ["job-102"]);
  assert.equal(byPhone[0].matchedOn, "phone");
  assert.equal(byPhone[0].phone, "(417) 555-9999");
  assert.equal((await searchFor(store, admin, "555-0101")).length, 1);
  assert.deepEqual(await searchFor(store, admin, "x"), []);
});

test("estimators find only their own jobs", async () => {
  assert.deepEqual(ids(await searchFor(store, user("est-1", "estimator"), "oak")), ["job-101"]);
  assert.deepEqual(ids(await searchFor(store, user("est-2", "estimator"), "oak")), []);
  assert.deepEqual(ids(await searchFor(store, user("est-2", "estimator"), "555-0101")), []);
});

test("production managers find their divisions' jobs from contract onward only", async () => {
  assert.deepEqual(ids(await searchFor(store, user("pm-roof", "production_manager"), "west plains")), ["job-104"]); // 101 and 105 are before contract
  assert.deepEqual(ids(await searchFor(store, user("pm-roof", "production_manager"), "pine")), []);       // siding job
  assert.deepEqual(ids(await searchFor(store, user("pm-gutter", "production_manager"), "oak")), []);
  const withContract = createMemorySearchStore([mk(110, { stage: "contract_signed" })], { pm: ["roofing"] });
  assert.deepEqual(ids(await searchFor(withContract, user("pm", "production_manager"), "oak")), ["job-110"]);
});

test("crew leaders find only confirmed trades assigned to them, by address, with no customer details", async () => {
  const crew = user("crew-1", "crew_leader");
  const hits = await searchFor(store, crew, "pine");
  assert.deepEqual(ids(hits), ["job-103"]);
  assert.equal(hits[0].customerName, null);
  assert.equal(hits[0].phone, null);
  assert.equal(hits[0].matchedOn, "address");
  assert.ok(!JSON.stringify(hits).includes("Name103") && !JSON.stringify(hits).includes("555"));
  assert.deepEqual(await searchFor(store, crew, "birch"), [], "an unconfirmed trade is not theirs yet");
  assert.deepEqual(await searchFor(store, crew, "name103"), [], "cannot search by customer name");
  assert.deepEqual(await searchFor(store, crew, "4175550103"), [], "cannot search by phone");
  assert.deepEqual(ids(await searchFor(store, crew, "job 103")), ["job-103"]);
  assert.deepEqual(await searchFor(store, user("crew-2", "crew_leader"), "pine"), []);
});

test("scopeFor gives every role a scope", () => {
  assert.equal(scopeFor({ id: "x", role: "csr" }, [])?.kind, "all");
  assert.equal(scopeFor({ id: "x", role: "accounting" }, [])?.kind, "all");
  assert.equal(scopeFor({ id: "x", role: "crew_leader" }, [])?.kind, "crew");
});
