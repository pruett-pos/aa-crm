import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { getJobOverviewStore } from "@/lib/jobs/index.ts";
import { checkAdvance } from "@/lib/jobs/advance.ts";

type Ctx = { params: Promise<{ jobId: string }> };
const Body = z.object({ to: z.string().max(40) });

// Roles: admin and the job's own estimator. Moves a job through the early steps that have no other screen:
// appointment set -> inspected, and for insurance jobs inspected -> contingency signed -> claim approved.
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  const { jobId } = await params;

  const store = getJobOverviewStore();
  const job = await store.getOverview(jobId);
  if (!job) return Response.json({ error: "not_found" }, { status: 404 });
  const verdict = checkAdvance(check.user, job, parsed.data.to);
  if (!verdict.ok) return Response.json({ error: verdict.error }, { status: verdict.error === "forbidden" ? 403 : 409 });
  const moved = await store.advanceStage(jobId, job.stage, parsed.data.to, check.user.id);
  if (!moved) return Response.json({ error: "stage_changed" }, { status: 409 });
  return Response.json({ stage: parsed.data.to });
}
