import { TemplateError } from "./template-service.ts";

const STATUS: Record<string, number> = {
  not_found: 404, forbidden: 403, invalid_template: 422, no_scope: 409, contract_signed: 409, wrong_trade: 400,
};

export function templateErrorResponse(e: unknown): Response {
  if (e instanceof TemplateError) return Response.json({ error: e.code, message: e.message }, { status: STATUS[e.code] ?? 400 });
  throw e;
}
