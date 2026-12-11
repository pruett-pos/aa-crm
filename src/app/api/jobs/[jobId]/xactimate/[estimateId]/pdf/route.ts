import { requireRole } from "@/lib/auth/index.ts";
import { xactimateDeps } from "@/lib/xactimate/index.ts";
import { canReadEstimatePdf } from "@/lib/xactimate/service.ts";

type Ctx = { params: Promise<{ jobId: string; estimateId: string }> };

// Roles: admin, accounting, or the job's own estimator. The original Xactimate PDF as uploaded.
export async function GET(_req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator", "accounting");
  if (!check.ok) return check.response;
  const { jobId, estimateId } = await params;
  const d = xactimateDeps();
  if (!(await canReadEstimatePdf(d, check.user, jobId))) return Response.json({ error: "not_found" }, { status: 404 });
  const bytes = await d.store.getPdf(jobId, estimateId);
  if (!bytes) return Response.json({ error: "not_found" }, { status: 404 });
  return new Response(Buffer.from(bytes), {
    headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="xactimate-estimate.pdf"`, "cache-control": "private, no-store" },
  });
}
