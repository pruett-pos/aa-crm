import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { templateDeps } from "@/lib/estimating/index.ts";
import { templateErrorResponse } from "@/lib/estimating/http.ts";
import { saveScopeAsTemplate } from "@/lib/estimating/template-service.ts";

type Ctx = { params: Promise<{ jobId: string; division: string }> };
const Body = z.object({ name: z.string().max(200) });

// Roles: admin, or the job's own estimator (checked again in the service). "Save this scope as my template": the trade's
// saved packages become a personal template only this person sees.
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  if (!allow(`templates:${check.user.id}`, 120, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  const { jobId, division } = await params;
  try {
    return Response.json({ template: await saveScopeAsTemplate(templateDeps(check.user), check.user, { jobId, division, name: parsed.data.name }) }, { status: 201 });
  } catch (e) {
    return templateErrorResponse(e);
  }
}
