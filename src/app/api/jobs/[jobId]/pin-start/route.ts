import { requireRole } from "@/lib/auth/index.ts";
import { getAerialStore, getGoogleSolarClient } from "@/lib/aerial/index.ts";
import { canPlacePin, pinStartCenter } from "@/lib/aerial/logic.ts";
import { START_ZOOM } from "@/lib/aerial/pin-geometry.ts";

type Ctx = { params: Promise<{ jobId: string }> };

// Roles: admin, CSR, or the job's own estimator. Where the pin map first opens (never returns anything but a point).
export async function GET(_req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "csr", "estimator");
  if (!check.ok) return check.response;
  const { jobId } = await params;
  const store = getAerialStore();
  const job = await store.getJob(jobId);
  if (!job || !canPlacePin(check.user, job)) return Response.json({ error: "not_found" }, { status: 404 });
  const start = await pinStartCenter({ store, client: getGoogleSolarClient() }, job);
  if (!start) return Response.json({ error: "no_start" }, { status: 404 });
  return Response.json({ ...start, zoom: START_ZOOM });
}
