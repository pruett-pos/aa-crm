import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { scopeAutoDeps } from "@/lib/estimating/index.ts";
import { templateErrorResponse } from "@/lib/estimating/http.ts";
import { refreshQuantities } from "@/lib/estimating/scope-auto.ts";

type Ctx = { params: Promise<{ jobId: string }> };

// Roles: admin, or the job's own estimator (checked again in the service). "Update quantities": automatic lines on every
// package take the newest Hover or typed-in measurements; manual lines are kept. Returns what changed.
export async function POST(_req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  if (!allow(`refreshqty:${check.user.id}`, 60, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  try {
    return Response.json(await refreshQuantities(scopeAutoDeps(), check.user, (await params).jobId));
  } catch (e) {
    return templateErrorResponse(e);
  }
}
