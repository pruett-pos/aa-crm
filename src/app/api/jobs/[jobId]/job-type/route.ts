import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { recordAudit } from "@/lib/audit/index.ts";
import { getJobOverviewStore } from "@/lib/jobs/index.ts";
import { confirmJobType } from "@/lib/jobs/job-type.ts";

type Ctx = { params: Promise<{ jobId: string }> };
const Body = z.object({ jobType: z.string().max(20) });
const STATUS = { not_found: 404, forbidden: 403, invalid_type: 400, already_confirmed: 409 } as const;

// Roles: admin and the job's own estimator. Settles a job the CSR booked as "not sure": insurance or retail.
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  const { jobId } = await params;
  const r = await confirmJobType(getJobOverviewStore(), check.user, jobId, parsed.data.jobType);
  if (!r.ok) return Response.json({ error: r.error }, { status: STATUS[r.error] });
  await recordAudit(check.user, { action: "job.job_type_confirmed", entityType: "job", entityId: jobId, summary: `Job ${r.job?.jobNumber ?? ""} confirmed as ${r.to}`, details: { to: r.to } });
  return Response.json({ jobType: r.to });
}
