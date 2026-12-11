import { requireRole } from "@/lib/auth/index.ts";
import { xactimateDeps } from "@/lib/xactimate/index.ts";
import { xactimateErrorResponse } from "@/lib/xactimate/http.ts";
import { loadReview } from "@/lib/xactimate/service.ts";

type Ctx = { params: Promise<{ jobId: string; estimateId: string }> };

// Roles: admin, or the job's own estimator. The review data: every parsed line, the checks, mapping suggestions and the
// supplement diff. It includes A&A's costs, so it is only for the people who build the scope.
export async function GET(_req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  const { jobId, estimateId } = await params;
  try {
    return Response.json(await loadReview(xactimateDeps(), check.user, jobId, estimateId));
  } catch (e) {
    return xactimateErrorResponse(e);
  }
}
