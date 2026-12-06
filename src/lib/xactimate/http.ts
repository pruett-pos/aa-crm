import { XactimateError } from "./service.ts";

const STATUS: Record<string, number> = {
  not_found: 404, forbidden: 403, not_insurance: 409, contract_signed: 409, already_applied: 409, would_replace: 409,
  too_large: 413,
};

/** Map a service error to a JSON response; anything else is rethrown (a 500, logged by the framework). */
export function xactimateErrorResponse(e: unknown): Response {
  if (e instanceof XactimateError) return Response.json({ error: e.code, message: e.message }, { status: STATUS[e.code] ?? 400 });
  if (e instanceof Error && e.message === "xactimate_not_draft") return Response.json({ error: "already_applied", message: "This estimate was already applied" }, { status: 409 });
  throw e;
}
