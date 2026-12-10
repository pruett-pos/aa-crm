// Builds a synthetic PDF laid out like an Xactimate estimate export (letterhead, sections with a column header row,
// numbered line items with notes under them, section totals, page breaks with "CONTINUED", and the summary).
// Used to test extraction and parsing end to end. Everything in it is made up.
import { PDFDocument, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";

export type FakeLine = { description: string; quantity: number; unit: string; unitPriceCents: number; taxCents: number; opCents: number; depreciationCents: number; note?: string; descriptionWrap?: string };
export type FakeEstimate = {
  name: string; priceList: string; claimNumber: string;
  sections: { name: string; lines: FakeLine[] }[];
  deductibleCents: number;
  /** Override printed summary figures (to test mismatch flagging). */
  summaryOverride?: Partial<Record<"lineItemTotal" | "rcv" | "acv", number>>;
  /** Replace one printed line's text with this (to test unreadable rows). */
  garbleLine?: { lineNo: number; text: string };
  linesPerPage?: number;
  /**
   * "wrapBelow" lays lines out like A&A's own Xactimate export: the numbers are on the first row of the description,
   * its wrapped words on the row below at the same left edge and in the same font, and notes in an italic font at that
   * same left edge. Default: the wrapped words come before the numbers and notes are indented.
   */
  layout?: "wrapAbove" | "wrapBelow";
};

export const money = (c: number) => {
  const s = (Math.abs(c) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return s;
};
export const lineRcv = (l: FakeLine) => Math.round(l.quantity * l.unitPriceCents) + l.taxCents + l.opCents;

export async function fakeXactimatePdf(e: FakeEstimate): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);
  const below = e.layout === "wrapBelow";
  let page: PDFPage; let y = 0; let pageNo = 0;
  const t = (p: PDFPage, s: string, x: number, yy: number, f: PDFFont = font) => p.drawText(s, { x, y: yy, size: 7, font: f });
  const right = (p: PDFPage, s: string, xr: number, yy: number) => t(p, s, xr - font.widthOfTextAtSize(s, 7), yy);
  const newPage = () => {
    if (pageNo > 0) t(page, `${e.name}   12/1/2026   Page: ${pageNo}`, 40, 30);
    page = doc.addPage([612, 792]); pageNo++; y = 750;
    t(page, "Example Insurance Company", 40, y); y -= 10;
    t(page, "PO Box 1, Anytown, MO 00000", 40, y); y -= 20;
  };
  const header = (title: string) => {
    t(page, title, 40, y); y -= 12;
    const cols: [string, number][] = [["DESCRIPTION", 40], ["QUANTITY", 270], ["UNIT PRICE", 330], ["TAX", 380], ["O&P", 420], ["RCV", 470], ["DEPREC.", 520], ["ACV", 565]];
    for (const [c, x] of cols) t(page, c, x, y);
    y -= 12;
  };
  newPage();
  t(page!, `Estimate: ${e.name}`, 40, y); t(page!, `Price List: ${e.priceList}`, 330, y); y -= 10;
  t(page!, `Claim Number: ${e.claimNumber}`, 40, y); y -= 20;

  let n = 0; let onPage = 0;
  const perPage = e.linesPerPage ?? 50;
  for (const s of e.sections) {
    header(s.name);
    for (const l of s.lines) {
      n++;
      if (onPage >= perPage) { newPage(); onPage = 0; header(`CONTINUED - ${s.name}`); }
      onPage++;
      const rcv = lineRcv(l);
      if (e.garbleLine?.lineNo === n) { t(page!, e.garbleLine.text, 40, y); y -= 10; continue; }
      t(page!, `${n}. ${l.description}`, 40, y);
      if (l.descriptionWrap && !below) { y -= 10; t(page!, l.descriptionWrap, 50, y); }
      right(page!, `${money(Math.round(l.quantity * 100))} ${l.unit}`, 315, y);
      right(page!, money(l.unitPriceCents), 365, y);
      right(page!, money(l.taxCents), 400, y);
      right(page!, money(l.opCents), 445, y);
      right(page!, money(rcv), 500, y);
      right(page!, `(${money(l.depreciationCents)})`, 550, y);
      right(page!, money(rcv - l.depreciationCents), 595, y);
      y -= 10;
      if (l.descriptionWrap && below) { t(page!, l.descriptionWrap, 40, y); y -= 10; }
      if (l.note && below) { t(page!, l.note, 40, y, italic); y -= 10; }
      else if (l.note) { t(page!, l.note, 50, y); y -= 10; }
    }
    const sum = (f: (l: FakeLine) => number) => s.lines.reduce((a, l) => a + f(l), 0);
    t(page!, `Totals: ${s.name}`, 40, y);
    right(page!, money(sum((l) => l.taxCents)), 400, y); right(page!, money(sum((l) => l.opCents)), 445, y);
    right(page!, money(sum(lineRcv)), 500, y); right(page!, money(sum((l) => l.depreciationCents)), 550, y);
    right(page!, money(sum((l) => lineRcv(l) - l.depreciationCents)), 595, y);
    y -= 20;
  }
  const all = e.sections.flatMap((s) => s.lines);
  const lit = all.reduce((a, l) => a + Math.round(l.quantity * l.unitPriceCents), 0);
  const tax = all.reduce((a, l) => a + l.taxCents, 0);
  const op = all.reduce((a, l) => a + l.opCents, 0);
  const dep = all.reduce((a, l) => a + l.depreciationCents, 0);
  const rcv = e.summaryOverride?.rcv ?? lit + tax + op;
  const acv = e.summaryOverride?.acv ?? rcv - dep;
  newPage();
  t(page!, "Summary for Dwelling", 40, y); y -= 14;
  const overhead = Math.floor(op / 2); const profit = op - overhead;
  const rows: [string, string][] = [
    ["Line Item Total", money(e.summaryOverride?.lineItemTotal ?? lit)], ["Material Sales Tax", money(tax)],
    ["Overhead", money(overhead)], ["Profit", money(profit)],
    ["Replacement Cost Value", `$${money(rcv)}`], ["Less Depreciation", `(${money(dep)})`],
    ["Actual Cash Value", `$${money(acv)}`], ["Less Deductible", `(${money(e.deductibleCents)})`],
    ["Net Claim", `$${money(acv - e.deductibleCents)}`],
  ];
  for (const [label, v] of rows) { t(page!, label, 60, y); right(page!, v, 400, y); y -= 12; }
  t(page!, `${e.name}   12/1/2026   Page: ${pageNo}`, 40, 30);
  return doc.save();
}

/** A roof and gutter claim in the shape of A&A's usual exports (made-up numbers). */
export const SAMPLE_FAKE: FakeEstimate = {
  name: "TEST_ROOF_GUTTER", priceList: "MORO8X_SEP26", claimNumber: "TEST-0001", deductibleCents: 100_000,
  sections: [
    { name: "Roof", lines: [
      { description: "Remove Laminated - comp. shingle rfg. - w/out felt", quantity: 24.67, unit: "SQ", unitPriceCents: 6_182, taxCents: 0, opCents: 30_502, depreciationCents: 0 },
      { description: "Laminated - comp. shingle rfg. - w/out felt", quantity: 27.33, unit: "SQ", unitPriceCents: 26_847, taxCents: 21_410, opCents: 151_028, depreciationCents: 98_412, note: "Incl. 10% waste" },
      { description: "Roofing felt - synthetic underlayment", quantity: 24.67, unit: "SQ", unitPriceCents: 4_386, taxCents: 2_105, opCents: 22_062, depreciationCents: 8_110 },
      { description: "Drip edge", quantity: 212.4, unit: "LF", unitPriceCents: 331, taxCents: 1_590, opCents: 14_380, depreciationCents: 4_002 },
      { description: "Hip / Ridge cap - Standard profile -", quantity: 88.5, unit: "LF", unitPriceCents: 573, taxCents: 980, opCents: 10_340, depreciationCents: 2_200, descriptionWrap: "composition shingles" },
    ] },
    { name: "Gutters", lines: [
      { description: "R&R Gutter / downspout - aluminum - up to 5\"", quantity: 146, unit: "LF", unitPriceCents: 1_104, taxCents: 2_870, opCents: 32_800, depreciationCents: 12_016 },
    ] },
    { name: "Debris Removal", lines: [
      { description: "Haul debris - per pickup truck load - including dump fees", quantity: 2, unit: "EA", unitPriceCents: 16_314, taxCents: 0, opCents: 6_526, depreciationCents: 0 },
    ] },
  ],
};
