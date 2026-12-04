import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { recordAudit } from "@/lib/audit/index.ts";
import { getAerialStore, getGoogleSolarClient } from "@/lib/aerial/index.ts";
import { canPlacePin, fetchEstimateForJob } from "@/lib/aerial/logic.ts";
import { validLatLng } from "@/lib/aerial/pin-geometry.ts";

type Ctx = { params: Promise<{ jobId: string }> };
const Body = z.object({ lat: z.number(), lng: z.number() });

// Roles: admin, CSR, or the job's own estimator. "Place pin on the roof": saves the chosen point on the property and
// fetches the aerial estimate from it, skipping the address lookup and the distance check (the person chose the building).
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "csr", "estimator");
  if (!check.ok) return check.response;
  if (!allow(`aerialpin:${check.user.id}`, 20, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const { jobId } = await params;
  const store = getAerialStore();
  const job = await store.getJob(jobId);
  if (!job || !canPlacePin(check.user, job)) return Response.json({ error: "not_found" }, { status: 404 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success || !validLatLng(parsed.data)) return Response.json({ error: "invalid" }, { status: 400 });
  const result = await fetchEstimateForJob({ store, client: getGoogleSolarClient() }, jobId, { pin: { ...parsed.data, by: check.user.id } });
  // The summary and details never carry the coordinates.
  await recordAudit(check.user, { action: "aerial.pinned", entityType: "job", entityId: jobId, summary: `Pinned the roof on job ${job.jobNumber}: ${result.status}`, details: { result } });
  return Response.json({ result });
}
