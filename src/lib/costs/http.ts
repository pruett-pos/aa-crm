import { CostError } from "./logic.ts";

const STATUS: Record<string, number> = {
  not_found: 404, forbidden: 403,
  duplicate_invoice: 409, not_waiting: 409, not_applied: 409, bill_in_quickbooks: 409,
  division_not_on_job: 400, no_parts: 400, split_doesnt_add_up: 422, totals_dont_add_up: 422,
  invoice_number_missing: 422, supplier_missing: 422, reason_required: 422, bad_type: 415, too_large: 413,
};

export function costErrorResponse(e: unknown): Response {
  if (e instanceof CostError) {
    return Response.json({ error: e.code, message: e.message, existingId: e.existingId }, { status: STATUS[e.code] ?? 400 });
  }
  throw e;
}
