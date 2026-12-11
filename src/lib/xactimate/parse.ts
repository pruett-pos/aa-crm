// Turn the text rows of an Xactimate estimate PDF into line items, sections and the summary.
// Pure. Never guesses: a row it cannot read fully is kept, with a problem, for the person to fix on the review screen.
import { parseXactimateMoneyCents, type XactimateSummary } from "../rules.ts";
import type { ParsedEstimate, ParsedLine, ParseProblem, TextRow } from "./types.ts";

const MONEY = String.raw`[(<]?-?\$?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}[)>]?`;
const QTY = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}`;
const UNIT = String.raw`[A-Z]{1,4}`;
// Depreciation details some carriers print between RCV and depreciation: age/life "15/30 yrs", condition, dep %.
const META = String.raw`(?:\d+\/\d+|\d+|yrs?|NA|N\/A|Avg\.|Good|Poor|Below|Above|\d+(?:\.\d+)?%|\[%\]|\[M\])`;
const TAIL = String.raw`((?:${MONEY}|${META})(?:\s+(?:${MONEY}|${META}))*)`;
const ITEM_FULL = new RegExp(String.raw`^(\d{1,4})\.\s+(.+?)\s+(${QTY})\s+(${UNIT})\s+${TAIL}$`);
const ITEM_START = /^(\d{1,4})\.\s+(.+)$/;
const CONTINUATION = new RegExp(String.raw`^(.*?)\s*(${QTY})\s+(${UNIT})\s+${TAIL}$`);
const PARTIAL = new RegExp(String.raw`^(.+?)\s+(${QTY})\s+(${UNIT})(?:\s|$)`);
const MONEY_ONLY = new RegExp(`^${MONEY}$`);
const HAS_MONEY = new RegExp(`(?:^|\\s)${MONEY}(?:\\s|$)`);
const ENDS_WITH_MONEY = new RegExp(`(?:^|\\s)${MONEY}$`);

/**
 * An unnumbered row that may be a line item printed badly: it ends with an amount (every line item ends with its
 * ACV or RCV) and has at least two. A note such as "267.92 LF eave x 3 ft + 119.5 LF valley x 3 ft." is neither.
 */
const looksLikeLineNumbers = (text: string) =>
  ENDS_WITH_MONEY.test(text) && text.split(/\s+/).filter((t) => MONEY_ONLY.test(t)).length >= 2;

/** Money columns that may follow quantity and unit, by the words of the column header row. */
type Col = "unitPrice" | "tax" | "op" | "rcv" | "depreciation" | "acv";
const DEFAULT_COLUMNS: Col[] = ["unitPrice", "tax", "op", "rcv", "depreciation", "acv"];

function columnsFromHeader(text: string): Col[] | null {
  const t = text.toUpperCase();
  if (!/\bQUANTITY\b/.test(t) || !/\bRCV\b/.test(t)) return null;
  const found: [number, Col][] = [];
  const at = (re: RegExp, c: Col) => { const m = re.exec(t); if (m) found.push([m.index, c]); };
  at(/UNIT\s*(PRICE|COST)?/, "unitPrice");
  at(/\bTAX\b/, "tax");
  at(/O\s*&\s*P/, "op");
  at(/\bRCV\b/, "rcv");
  at(/DEPREC/, "depreciation");
  at(/\bACV\b/, "acv");
  return found.sort((a, b) => a[0] - b[0]).map(([, c]) => c);
}

const SUMMARY_LABELS: [RegExp, keyof XactimateSummary][] = [
  [/^Line Item Total\b/i, "lineItemTotalCents"],
  [/^(Material )?Sales Tax\b/i, "materialTaxCents"],
  [/^Overhead\b/i, "overheadCents"],
  [/^Profit\b/i, "profitCents"],
  [/^Replacement Cost Value\b/i, "rcvCents"],
  [/^Less (Recoverable )?Depreciation\b/i, "depreciationCents"],
  [/^Actual Cash Value\b/i, "acvCents"],
  [/^Less Deductible\b/i, "deductibleCents"],
  [/^Net Claim\b/i, "netClaimCents"],
];

const IGNORED = [/\bPage:?\s*\d+/i, /^Date:/i];
const TOTALS = /^(Line Item )?Totals?:/i;
const END_OF_ITEMS = /^(Summary for|Recap (by|of)|Grand Total Areas)/i;

/** "CONTINUED - Roof" -> "Roof". */
const cleanSection = (s: string) => s.replace(/^CONTINUED\s*-\s*/i, "").trim();

function emptySummary(): XactimateSummary {
  return {
    lineItemTotalCents: null, materialTaxCents: null, overheadCents: null, profitCents: null, rcvCents: null,
    depreciationCents: null, acvCents: null, deductibleCents: null, netClaimCents: null,
  };
}

/** Read the money columns of a line from its tail tokens. Returns null values plus a problem when they do not fit. */
function readTail(tail: string, columns: Col[], raw: string): Pick<ParsedLine, "unitPriceCents" | "taxCents" | "opCents" | "rcvCents" | "depreciationCents" | "acvCents"> & { problems: ParseProblem[] } {
  const money = tail.split(/\s+/).filter((t) => MONEY_ONLY.test(t));
  const out = { unitPriceCents: null, taxCents: null, opCents: null, rcvCents: null, depreciationCents: null, acvCents: null, problems: [] as ParseProblem[] } as
    Pick<ParsedLine, "unitPriceCents" | "taxCents" | "opCents" | "rcvCents" | "depreciationCents" | "acvCents"> & { problems: ParseProblem[] };
  if (money.length !== columns.length) {
    out.problems.push({ field: "numbers", message: `Expected ${columns.length} amounts after the unit, found ${money.length}`, raw });
    return out;
  }
  const key: Record<Col, keyof typeof out> = {
    unitPrice: "unitPriceCents", tax: "taxCents", op: "opCents", rcv: "rcvCents", depreciation: "depreciationCents", acv: "acvCents",
  };
  columns.forEach((c, i) => {
    const v = parseXactimateMoneyCents(money[i]);
    if (v === null) out.problems.push({ field: c, message: `Could not read ${c}`, raw: money[i] });
    (out as Record<string, unknown>)[key[c]] = v;
  });
  // A column this estimate does not print is zero on every line (e.g. no O&P column: O&P is only in the summary).
  for (const c of DEFAULT_COLUMNS) if (!columns.includes(c) && c !== "unitPrice" && c !== "rcv" && c !== "acv") (out as Record<string, unknown>)[key[c]] = 0;
  return out;
}

const parseQty = (s: string) => Number(s.replace(/,/g, ""));

export function parseEstimate(rows: TextRow[]): ParsedEstimate {
  const est: ParsedEstimate = {
    estimateName: null, priceList: null, claimNumber: null, sections: [], lines: [], summary: emptySummary(), problems: [],
  };
  let mode: "header" | "items" | "after" = "header";
  let columns: Col[] = DEFAULT_COLUMNS;
  let section = "";
  let pending: string[] = [];         // text rows not yet known to be a note or a section name
  let pageTop = false;                // rows at the top of a page before the column header are the page's letterhead
  let open: ParsedLine | null = null; // a line whose numbers have not been found yet (description wrapped)
  // The line just read with all its numbers. Some exports wrap the description BELOW the numbers: a following row at
  // the same left edge and in the same font as that line is the rest of its description. Notes are printed in another
  // font (or indented), so they never match. Without position and font (or if they differ) the row stays a note.
  let wrapOf: { line: ParsedLine; x: number; font: string } | null = null;
  let page = 0;

  const last = () => est.lines.at(-1) ?? null;
  const flushNotes = () => {
    // Rows at the top of a page (letterhead) before anything else on it are never notes.
    if (pageTop) { pending = []; return; }
    const l = last();
    if (pending.length && l) {
      const text = pending.join(" ").trim();
      l.note = l.note ? `${l.note} ${text}` : text;
    } else if (pending.length) {
      for (const p of pending) est.problems.push({ field: "row", message: "Text before the first line item was not understood", raw: p });
    }
    pending = [];
  };
  const closeOpen = () => {
    if (!open) return;
    open.problems.push({ field: "numbers", message: "Could not find the numbers for this line", raw: open.raw });
    open = null;
  };
  const addLine = (l: ParsedLine) => {
    if (!est.sections.includes(l.section)) est.sections.push(l.section);
    est.lines.push(l);
  };

  const wrapTarget = (row: TextRow): typeof wrapOf =>
    row.x === undefined || row.font === undefined ? null : { line: last()!, x: row.x, font: row.font };

  for (const row of rows) {
    const text = row.text.trim();
    if (!text || IGNORED.some((r) => r.test(text))) continue;
    const wrap = row.page === page ? wrapOf : null;
    wrapOf = null;
    if (row.page !== page) {
      // Notes printed at the bottom of a page belong to the line above them.
      if (mode === "items") flushNotes();
      page = row.page;
      pageTop = mode === "items";
      if (pageTop) pending = [];
    }

    // Header facts can be anywhere (usually page 1, often several on one row).
    const price = /Price List:\s*([A-Z0-9_]+)/i.exec(text);
    if (price && !est.priceList) est.priceList = price[1].toUpperCase();
    const claim = /Claim (?:Number|#|No\.?):\s*([A-Z0-9-]+)/i.exec(text);
    if (claim && !est.claimNumber) est.claimNumber = claim[1];
    const name = /^Estimate:\s*(.+?)(?:\s+(?:Price List|Claim|Date|Type of Loss)\b.*)?$/i.exec(text);
    if (name && !est.estimateName) est.estimateName = name[1].trim();
    if (price || claim || name) { if (mode !== "items") continue; }

    // Summary labels are read wherever they appear after the line items.
    if (mode !== "header") {
      const label = SUMMARY_LABELS.find(([re]) => re.test(text));
      if (label) {
        if (mode === "items") { closeOpen(); flushNotes(); mode = "after"; }
        const tokens = text.split(/\s+/).filter((t) => MONEY_ONLY.test(t));
        const v = tokens.length ? parseXactimateMoneyCents(tokens.at(-1)!) : null;
        if (v === null) est.problems.push({ field: label[1], message: "Could not read this summary amount", raw: text });
        else if (est.summary[label[1]] === null) est.summary[label[1]] = v;
        continue;
      }
    }
    if (END_OF_ITEMS.test(text)) {
      if (mode === "items") { closeOpen(); flushNotes(); }
      mode = "after";
      continue;
    }

    const header = columnsFromHeader(text);
    if (header) {
      closeOpen();
      // The row just above the column header is the section (room) name; anything earlier is a note for the line above.
      const name = pending.pop();
      if (mode === "items") flushNotes();
      pending = [];
      if (name) section = cleanSection(name);
      columns = header;
      mode = "items";
      pageTop = false;
      continue;
    }
    if (mode !== "items") {
      // Before the line items: remember the latest rows, the last of which may name the first section.
      if (mode === "header") pending = [...pending.slice(-4), text];
      continue;
    }

    if (TOTALS.test(text)) { closeOpen(); flushNotes(); continue; }

    const full = ITEM_FULL.exec(text);
    if (full) {
      closeOpen();
      flushNotes();
      pending = []; pageTop = false;
      const tail = readTail(full[5], columns, text);
      addLine({
        lineNo: Number(full[1]), section: section || "Estimate", description: full[2].trim(),
        quantity: parseQty(full[3]), unit: full[4], ...tail, note: null, raw: text,
      });
      wrapOf = wrapTarget(row);
      continue;
    }
    const start = ITEM_START.exec(text);
    if (start && !HAS_MONEY.test(text)) {
      // The description wraps: the numbers come on a following row.
      closeOpen();
      flushNotes();
      pending = []; pageTop = false;
      open = {
        lineNo: Number(start[1]), section: section || "Estimate", description: start[2].trim(), quantity: null, unit: null,
        unitPriceCents: null, taxCents: null, opCents: null, rcvCents: null, depreciationCents: null, acvCents: null,
        note: null, problems: [], raw: text,
      };
      addLine(open);
      continue;
    }
    if (open) {
      const cont = CONTINUATION.exec(text);
      if (cont) {
        const tail = readTail(cont[4], columns, `${open.raw} ${text}`);
        Object.assign(open, {
          description: `${open.description} ${cont[1]}`.trim(), quantity: parseQty(cont[2]), unit: cont[3], ...tail,
          raw: `${open.raw} ${text}`,
        });
        open = null;
        continue;
      }
      if (!HAS_MONEY.test(text)) { open.description = `${open.description} ${text}`.trim(); open.raw = `${open.raw} ${text}`; continue; }
    }
    if (wrap && pending.length === 0 && !start && !HAS_MONEY.test(text) && row.font === wrap.font && row.x !== undefined &&
        Math.abs(row.x - wrap.x) < 1) {
      wrap.line.description = `${wrap.line.description} ${text}`.trim();
      wrap.line.raw = `${wrap.line.raw} ${text}`;
      wrapOf = wrap;
      continue;
    }
    if (start || looksLikeLineNumbers(text)) {
      // Looks like a line item but does not fit the columns: keep it, flagged, so nothing silently disappears.
      closeOpen();
      flushNotes();
      pageTop = false;
      // Keep what can be read for sure: the description and the quantity and unit, when they are printed cleanly.
      const partial = start ? PARTIAL.exec(start[2]) : null;
      addLine({
        lineNo: start ? Number(start[1]) : null, section: section || "Estimate", description: partial ? partial[1] : start ? start[2] : text,
        quantity: partial ? parseQty(partial[2]) : null, unit: partial ? partial[3] : null, unitPriceCents: null, taxCents: null, opCents: null, rcvCents: null, depreciationCents: null,
        acvCents: null, note: null, raw: text,
        problems: [{ field: "numbers", message: "This row could not be read; type its numbers in from the PDF", raw: text }],
      });
      continue;
    }
    pending.push(text);
  }
  closeOpen();
  if (mode === "items") flushNotes();

  if (!est.estimateName) est.problems.push({ field: "estimateName", message: "Estimate name not found" });
  if (!est.priceList) est.problems.push({ field: "priceList", message: "Price list not found" });
  if (est.lines.length === 0) est.problems.push({ field: "lines", message: "No line items found. Is this an Xactimate estimate?" });
  for (const [k, v] of Object.entries(est.summary)) {
    if (v === null && k !== "deductibleCents" && k !== "netClaimCents") est.problems.push({ field: k, message: "Summary amount not found" });
  }
  return est;
}
