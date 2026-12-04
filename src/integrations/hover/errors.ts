// What Hover said when it refused a call, cleaned so it is safe to store and show: no token, no customer or address text.
// The record is for diagnosing the next failure (for example "Hover returned 403: not allowed to create jobs"), nothing more.

const MAX = 300;

function flatten(v: unknown, depth = 0): string[] {
  if (v === null || v === undefined || depth > 3) return [];
  if (typeof v === "string") return [v];
  if (typeof v === "number" || typeof v === "boolean") return [String(v)];
  if (Array.isArray(v)) return v.flatMap((x) => flatten(x, depth + 1));
  if (typeof v === "object") {
    return Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => {
      const inner = flatten(x, depth + 1);
      return inner.length ? inner.map((s) => `${k} ${s}`) : inner;
    });
  }
  return [];
}

/** The readable part of an error body: JSON `error`, `error_description`, `message`, `errors`; else plain text with HTML removed. */
export function extractHoverMessage(bodyText: string): string {
  const text = bodyText.trim();
  if (!text) return "";
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    if (j && typeof j === "object" && !Array.isArray(j)) {
      const parts = ["error", "error_description", "message", "errors"].flatMap((k) => flatten(j[k]));
      if (parts.length) return parts.join("; ");
    }
    return flatten(j).slice(0, 5).join("; ");
  } catch {
    return text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Remove anything that could be client data or a credential, then shorten. `secrets` are the values we sent
 * (names, address parts, email, phone, search text): Hover sometimes echoes them back.
 */
export function redactHoverMessage(message: string, secrets: readonly string[] = []): string {
  let out = message;
  for (const s of [...secrets].filter((x) => x.trim().length >= 3).sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(escapeRe(s.trim()), "gi"), "[removed]");
  }
  out = out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "[removed]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[removed]")
    .replace(/\+?\d[\d\s().-]{6,}\d/g, "[removed]")
    .replace(/[A-Za-z0-9_-]{24,}/g, "[removed]")
    .replace(/\s+/g, " ")
    .trim();
  return out.length > MAX ? `${out.slice(0, MAX - 1)}…` : out;
}

export const hoverErrorDetail = (bodyText: string, secrets: readonly string[] = []) => redactHoverMessage(extractHoverMessage(bodyText), secrets);
