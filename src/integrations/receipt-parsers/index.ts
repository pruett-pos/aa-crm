// Known-format receipt parsers. A parser reads one supplier's invoice layout without calling Claude, and wins over
// Claude when it recognises the document. The registry is empty for now: every supplier goes through Claude
// (src/integrations/anthropic/extract.ts). A Pruett parser is added here once an anonymized sample invoice is in the repo
// (fake customer name and "123 Test St"; never real customer data).
import type { ExtractResult, ReceiptEmail } from "../anthropic/extract.ts";

export interface ReceiptParser {
  /** Short name for logs, like "pruett". */
  name: string;
  /** Return a result when this parser recognises the email or its file, otherwise null (then Claude reads it). */
  parse(email: ReceiptEmail): Promise<ExtractResult | null>;
}

export const PARSERS: ReceiptParser[] = [];

/** Try each known-format parser in turn, then fall back to `fallback` (Claude). */
export function withKnownParsers(fallback: (e: ReceiptEmail) => Promise<ExtractResult>, parsers: ReceiptParser[] = PARSERS) {
  return async (email: ReceiptEmail): Promise<ExtractResult> => {
    for (const p of parsers) {
      const r = await p.parse(email);
      if (r) return r;
    }
    return fallback(email);
  };
}
