import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { packageFillDeps } from "@/lib/estimating/index.ts";
import { templateErrorResponse } from "@/lib/estimating/http.ts";
import { FromPackageBody } from "@/lib/estimating/package-body.ts";
import { fillFromPackage } from "@/lib/estimating/scope-auto.ts";

type Ctx = { params: Promise<{ jobId: string }> };

// Roles: admin, or the job's own estimator (checked again in the service). "Start from package": for each trade the
// package covers, the lines its template fills (the same fill as "Start from template"). Scope lines are not saved and no
// price is set here. The only thing written is a trade the estimator confirmed adding to the job (`addDivisions`).
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  if (!allow(`fromtemplate:${check.user.id}`, 120, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = FromPackageBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  try {
    return Response.json(await fillFromPackage(packageFillDeps(), check.user, { jobId: (await params).jobId, ...parsed.data }));
  } catch (e) {
    return templateErrorResponse(e);
  }
}
