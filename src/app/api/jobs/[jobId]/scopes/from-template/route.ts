import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { scopeAutoDeps } from "@/lib/estimating/index.ts";
import { templateErrorResponse } from "@/lib/estimating/http.ts";
import { fillFromTemplate } from "@/lib/estimating/scope-auto.ts";

type Ctx = { params: Promise<{ jobId: string }> };
const Body = z.object({ templateId: z.string().max(64), division: z.string().max(30), tier: z.enum(["good", "better", "best"]) });

// Roles: admin, or the job's own estimator (checked again in the service). "Start from template": returns the lines to add
// to the builder, with quantities from the job's newest Hover or typed-in measurements. Nothing is saved and no price is
// set here; the scope is priced by computeScope when it is saved.
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  if (!allow(`fromtemplate:${check.user.id}`, 120, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  try {
    return Response.json(await fillFromTemplate(scopeAutoDeps(), check.user, { jobId: (await params).jobId, ...parsed.data }));
  } catch (e) {
    return templateErrorResponse(e);
  }
}
