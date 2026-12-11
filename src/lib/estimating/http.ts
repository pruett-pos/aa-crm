import { TemplateError } from "./template-service.ts";

const STATUS: Record<string, number> = {
  not_found: 404, forbidden: 403, invalid_template: 422, no_scope: 409, contract_signed: 409, wrong_trade: 400,
  in_use: 409, needs_trades: 409, needs_choice: 409, cannot_add_trade: 409, carrier_priced: 409,
};

export function templateErrorResponse(e: unknown): Response {
  if (e instanceof TemplateError) return Response.json({ error: e.code, message: e.message, ...(e.divisions ? { divisions: e.divisions } : {}) }, { status: STATUS[e.code] ?? 400 });
  throw e;
}
