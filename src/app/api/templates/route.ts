import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { templateDeps } from "@/lib/estimating/index.ts";
import { templateErrorResponse } from "@/lib/estimating/http.ts";
import { TemplateBody, toInput } from "@/lib/estimating/template-body.ts";
import { createTemplate, listTemplates } from "@/lib/estimating/template-service.ts";
import type { Division } from "@/lib/rules.ts";

// Roles: admin and estimators. GET lists the templates this person may see (company ones, their own, and for an admin
// everyone's personal ones), optionally for one trade. POST makes one: `company: true` only for an admin; otherwise a
// personal template. No money is calculated here.
export async function GET(req: Request) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  const division = new URL(req.url).searchParams.get("division") ?? undefined;
  try {
    return Response.json({ templates: await listTemplates(templateDeps(check.user).store, check.user, { division: division as Division | undefined }) });
  } catch (e) {
    return templateErrorResponse(e);
  }
}

export async function POST(req: Request) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  if (!allow(`templates:${check.user.id}`, 120, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = TemplateBody.extend({ company: z.boolean().default(false) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  const { company, ...body } = parsed.data;
  try {
    return Response.json({ template: await createTemplate(templateDeps(check.user), check.user, toInput(body), company) }, { status: 201 });
  } catch (e) {
    return templateErrorResponse(e);
  }
}
