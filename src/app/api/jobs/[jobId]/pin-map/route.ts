import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { getAerialStore, getGoogleSolarClient } from "@/lib/aerial/index.ts";
import { canPlacePin } from "@/lib/aerial/logic.ts";
import { clampZoom, validLatLng } from "@/lib/aerial/pin-geometry.ts";

type Ctx = { params: Promise<{ jobId: string }> };

// Roles: admin, CSR, or the job's own estimator. One satellite picture for the pin picker, fetched by the server so the
// Google key never reaches the browser. The call is recorded as endpoint and result only (no coordinates).
export async function GET(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "csr", "estimator");
  if (!check.ok) return check.response;
  if (!allow(`pinmap:${check.user.id}`, 300, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const { jobId } = await params;
  const job = await getAerialStore().getJob(jobId);
  if (!job || !canPlacePin(check.user, job)) return Response.json({ error: "not_found" }, { status: 404 });
  const q = new URL(req.url).searchParams;
  const point = { lat: Number(q.get("lat")), lng: Number(q.get("lng")) };
  if (q.get("lat") === null || q.get("lng") === null || !validLatLng(point)) return Response.json({ error: "invalid" }, { status: 400 });
  const client = getGoogleSolarClient();
  if (!client) return Response.json({ error: "not_configured" }, { status: 503 });
  try {
    const img = await client.satelliteImage(point.lat, point.lng, clampZoom(Number(q.get("zoom"))));
    return new Response(Buffer.from(img.data), { headers: { "content-type": img.mime, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" } });
  } catch {
    return Response.json({ error: "map_unavailable" }, { status: 502 });
  }
}
