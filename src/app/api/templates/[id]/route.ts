import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { templateDeps } from "@/lib/estimating/index.ts";
import { templateErrorResponse } from "@/lib/estimating/http.ts";
import { TemplateBody, toInput } from "@/lib/estimating/template-body.ts";
import { deleteTemplate, getTemplate, updateTemplate } from "@/lib/estimating/template-service.ts";

type Ctx = { params: Promise<{ id: string }> };

// Roles: admin and estimators, then the service checks the template: a company template is changed only by an admin,
// a personal one only by its owner. Someone else's personal template reads as not found.
export async function GET(_req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  try {
    return Response.json({ template: await getTemplate(templateDeps(check.user).store, check.user, (await params).id) });
  } catch (e) {
    return templateErrorResponse(e);
  }
}

export async function PUT(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  if (!allow(`templates:${check.user.id}`, 120, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = TemplateBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  try {
    return Response.json({ template: await updateTemplate(templateDeps(check.user), check.user, (await params).id, toInput(parsed.data)) });
  } catch (e) {
    return templateErrorResponse(e);
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  if (!allow(`templates:${check.user.id}`, 120, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  try {
    await deleteTemplate(templateDeps(check.user), check.user, (await params).id);
    return Response.json({ ok: true });
  } catch (e) {
    return templateErrorResponse(e);
  }
}
