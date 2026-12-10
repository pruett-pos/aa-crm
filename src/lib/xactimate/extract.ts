// PDF text extraction for Xactimate estimates. The only place the PDF library is used.
import { getDocumentProxy } from "unpdf";
import type { TextRow } from "./types.ts";

/** Text on the same baseline within this many points is one row. */
const ROW_TOLERANCE = 2;
export const MAX_PAGES = 200;

type Item = { str: string; x: number; y: number; font?: string };

/** Read every page's text and group it into rows, top to bottom, left to right. */
export async function extractRows(pdfBytes: Uint8Array): Promise<TextRow[]> {
  // pdf.js takes ownership of the buffer it is given; pass a copy so the caller's bytes stay intact.
  const pdf = await getDocumentProxy(new Uint8Array(pdfBytes));
  if (pdf.numPages > MAX_PAGES) throw new Error("too_many_pages");
  const rows: TextRow[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    const items: Item[] = [];
    for (const it of content.items as { str?: string; transform?: number[]; fontName?: string }[]) {
      if (typeof it.str !== "string" || !it.transform || it.str.trim() === "") continue;
      items.push({ str: it.str, x: it.transform[4], y: it.transform[5], font: it.fontName });
    }
    rows.push(...groupRows(items, n));
  }
  await pdf.cleanup();
  return rows;
}

/** Group text pieces into rows (pure; exported for tests). */
export function groupRows(items: Item[], page: number): TextRow[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: Item[][] = [];
  for (const it of sorted) {
    const g = groups.at(-1);
    if (g && Math.abs(g[0].y - it.y) <= ROW_TOLERANCE) g.push(it);
    else groups.push([it]);
  }
  return groups.map((g) => {
    g.sort((a, b) => a.x - b.x);
    const row: TextRow = { page, y: g[0].y, text: g.map((i) => i.str.trim()).join(" ").replace(/\s+/g, " ").trim(), x: g[0].x };
    if (g[0].font) row.font = g[0].font;
    return row;
  });
}
