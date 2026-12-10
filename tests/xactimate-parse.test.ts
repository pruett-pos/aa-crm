// Reading Xactimate estimate PDFs: extraction (unpdf) + parsing, end to end on PDFs laid out like an Xactimate export.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { extractRows, groupRows } from "../src/lib/xactimate/extract.ts";
import { parseEstimate } from "../src/lib/xactimate/parse.ts";
import { checkEstimate, isClean } from "../src/lib/xactimate/checks.ts";
import { fakeXactimatePdf, lineRcv, SAMPLE_FAKE } from "./helpers/xactimate-pdf.ts";

const read = async (pdf: Uint8Array) => parseEstimate(await extractRows(pdf));

test("rows: text on one baseline is one row, left to right, top to bottom", () => {
  const rows = groupRows([{ str: "B", x: 50, y: 700.5 }, { str: "A", x: 10, y: 700 }, { str: "C", x: 10, y: 690 }], 1);
  assert.deepEqual(rows.map((r) => r.text), ["A B", "C"]);
});

test("parses header, sections, every line with all numbers, notes, and the summary", async () => {
  const e = await read(await fakeXactimatePdf(SAMPLE_FAKE));
  assert.equal(e.estimateName, "TEST_ROOF_GUTTER");
  assert.equal(e.priceList, "MORO8X_SEP26");
  assert.equal(e.claimNumber, "TEST-0001");
  assert.deepEqual(e.sections, ["Roof", "Gutters", "Debris Removal"]);
  const all = SAMPLE_FAKE.sections.flatMap((s) => s.lines.map((l) => ({ ...l, section: s.name })));
  assert.equal(e.lines.length, all.length);
  e.lines.forEach((l, i) => {
    const want = all[i];
    assert.equal(l.lineNo, i + 1);
    assert.equal(l.section, want.section);
    assert.equal(l.description, want.descriptionWrap ? `${want.description} ${want.descriptionWrap}` : want.description);
    assert.equal(l.quantity, want.quantity);
    assert.equal(l.unit, want.unit);
    assert.equal(l.unitPriceCents, want.unitPriceCents);
    assert.equal(l.taxCents, want.taxCents);
    assert.equal(l.opCents, want.opCents);
    assert.equal(l.rcvCents, lineRcv(want));
    assert.equal(l.depreciationCents, want.depreciationCents);
    assert.equal(l.acvCents, lineRcv(want) - want.depreciationCents);
    assert.equal(l.note, want.note ?? null);
    assert.deepEqual(l.problems, []);
  });
  const rcv = all.reduce((s, l) => s + lineRcv(l), 0);
  assert.equal(e.summary.rcvCents, rcv);
  assert.equal(e.summary.deductibleCents, 100_000);
  assert.equal(e.summary.netClaimCents, e.summary.acvCents! - 100_000);
  assert.deepEqual(e.problems, []);
  assert.ok(isClean(checkEstimate(e.lines, e.summary)));
});

test("page breaks: the letterhead on each page is never a note, and CONTINUED sections stay one section", async () => {
  const e = await read(await fakeXactimatePdf({ ...SAMPLE_FAKE, linesPerPage: 2 }));
  assert.deepEqual(e.sections, ["Roof", "Gutters", "Debris Removal"]);
  assert.deepEqual(e.lines.map((l) => l.note), [null, "Incl. 10% waste", null, null, null, null, null]);
  assert.ok(isClean(checkEstimate(e.lines, e.summary)));
});

test("A&A's own export: description wrapped below the numbers, notes in italics, notes that start with a measurement", async () => {
  const sections = SAMPLE_FAKE.sections.map((sec) => ({
    ...sec,
    lines: sec.lines.map((l, i) => (sec.name === "Roof" && i === 0 ? { ...l, note: "267.92 LF eave x 3 ft + 119.5 LF valley x 3 ft." } : l)),
  }));
  const fake = { ...SAMPLE_FAKE, sections, layout: "wrapBelow" as const };
  const e = await read(await fakeXactimatePdf(fake));
  const all = sections.flatMap((s) => s.lines);
  assert.equal(e.lines.length, all.length, "a note that starts with a number is not a line item");
  e.lines.forEach((l, i) => {
    const want = all[i];
    assert.equal(l.description, want.descriptionWrap ? `${want.description} ${want.descriptionWrap}` : want.description);
    assert.equal(l.note, want.note ?? null);
    assert.deepEqual(l.problems, []);
  });
  assert.ok(isClean(checkEstimate(e.lines, e.summary)));
});

test("an unnumbered row that ends in amounts is still kept and flagged as an unreadable line", () => {
  const rows = [
    { page: 1, y: 700, text: "Price List: MORO8X_SEP26" },
    { page: 1, y: 690, text: "Roof" },
    { page: 1, y: 680, text: "DESCRIPTION QUANTITY UNIT PRICE TAX O&P RCV DEPREC. ACV" },
    { page: 1, y: 670, text: "1. Step flashing 9.67 LF 9.33 1.84 18.40 110.46 (0.00) 110.46" },
    { page: 1, y: 660, text: "Drip edge 2l2.40 LF 3.31 15.90 143.80" },
  ];
  const e = parseEstimate(rows);
  assert.equal(e.lines.length, 2);
  assert.ok(e.lines[1].problems.length > 0);
});

test("a summary that does not match its lines is flagged, not corrected", async () => {
  const e = await read(await fakeXactimatePdf({ ...SAMPLE_FAKE, summaryOverride: { rcv: 1_000_000 } }));
  assert.equal(e.summary.rcvCents, 1_000_000, "the PDF's figure is kept as printed");
  const c = checkEstimate(e.lines, e.summary);
  assert.ok(c.summaryMismatches.some((m) => m.field === "rcv" && m.pdfCents === 1_000_000));
  assert.equal(isClean(c), false);
});

test("a row that cannot be read is kept and highlighted, never guessed or dropped", async () => {
  const e = await read(await fakeXactimatePdf({ ...SAMPLE_FAKE, garbleLine: { lineNo: 4, text: "4. Drip edge 212.40 LF 3.31 15.9O 143.80" } }));
  assert.equal(e.lines.length, 7);
  const bad = e.lines[3];
  assert.equal(bad.lineNo, 4);
  assert.equal(bad.rcvCents, null);
  assert.equal(bad.description, "Drip edge", "the description is kept clean so a remembered mapping still applies");
  assert.equal(bad.quantity, 212.4);
  assert.equal(bad.unit, "LF");
  assert.ok(bad.problems.length > 0);
  assert.match(bad.raw, /Drip edge/);
  const c = checkEstimate(e.lines, e.summary);
  assert.deepEqual(c.unreadableLines, [3]);
});

test("a PDF that is not an Xactimate estimate reports what is missing", () => {
  const e = parseEstimate([{ page: 1, y: 700, text: "Hello world" }]);
  assert.deepEqual(e.lines, []);
  assert.ok(e.problems.some((p) => p.field === "lines"));
  assert.ok(e.problems.some((p) => p.field === "priceList"));
});

// The anonymized export AL attached ("Roof & Gutter Replacement - Claim Scope"). Committed only after the customer's
// name and address were replaced (fake name, 123 Test St). Skipped until it is in tests/fixtures/.
const FIXTURE = new URL("./fixtures/xactimate-sample.pdf", import.meta.url).pathname;
const noFixture = existsSync(FIXTURE) ? false : "tests/fixtures/xactimate-sample.pdf has not been added yet";

test("the A&A sample export: 12 lines, sections, and totals matching $26,654.86 RCV", { skip: noFixture }, async () => {
  const e = await read(new Uint8Array(readFileSync(FIXTURE)));
  assert.equal(e.priceList, "MORO8X_SEP26");
  assert.equal(e.lines.length, 12);
  assert.ok(e.lines.every((l) => l.problems.length === 0), JSON.stringify(e.lines.filter((l) => l.problems.length)));
  assert.equal(e.summary.rcvCents, 2_665_486);
  assert.equal(e.lines.reduce((s, l) => s + (l.rcvCents ?? 0), 0), 2_665_486);
  const c = checkEstimate(e.lines, e.summary);
  assert.deepEqual(c.summaryMismatches, []);
  assert.deepEqual(c.lineMismatches, []);
  for (const s of ["Roof", "Gutters", "Debris Removal"]) assert.ok(e.sections.some((x) => x.includes(s)), s);
  assert.ok(e.lines.some((l) => /waste/i.test(l.note ?? "")));
  // Descriptions wrap below the numbers in this export; notes are in another font.
  assert.equal(e.lines[1].description, "Laminated - comp. shingle rfg. - w/out felt");
  assert.equal(e.lines[10].description, 'R&R Gutter / downspout - aluminum - up to 5"');
  assert.equal(e.lines[3].note, "267.92 LF eave x 3 ft + 119.5 LF valley x 3 ft.");
  assert.equal(e.lines[11].note, "Gutter debris - aluminum gutter and downspout, approx. 307 lb.");
});

test("the sample fixture carries no real customer data", { skip: noFixture }, async () => {
  const text = (await extractRows(new Uint8Array(readFileSync(FIXTURE)))).map((r) => r.text).join("\n");
  assert.match(text, /123 Test St/);
});
