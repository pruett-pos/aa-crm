import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { getCompanyCamClient, getCompanyCamStore } from "@/lib/companycam/index.ts";
import { canSeePhotos } from "@/lib/companycam/logic.ts";
import { PHOTO_MAX_BYTES, UploadError, uploadJobPhoto } from "@/lib/companycam/upload.ts";
import { getProductionStore } from "@/lib/production/index.ts";
import { publicUrl } from "@/lib/public-url.ts";

type Ctx = { params: Promise<{ jobId: string }> };
const STATUS: Record<string, number> = { not_configured: 503, not_linked: 409, bad_type: 415, too_large: 413, empty: 400, busy: 429, service_error: 502 };

// Admin, the job's estimator, a PM with a trade on the job, and a crew leader assigned to a confirmed trade take photos (canSeePhotos). The picture goes to CompanyCam, not our database.
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator", "production_manager", "crew_leader");
  if (!check.ok) return check.response;
  if (!allow(`photo-upload:${check.user.id}`, 40, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const { jobId } = await params;
  const actor = { id: check.user.id, role: check.user.role };
  const prod = getProductionStore();
  const job = await prod.getJob(jobId);
  if (!job) return Response.json({ error: "not_found" }, { status: 404 });
  const [trades, pm] = await Promise.all([prod.listTrades(jobId), prod.pmDivisions(actor.id)]);
  if (!canSeePhotos(actor, job, trades, pm)) return Response.json({ error: "forbidden" }, { status: 403 });

  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > PHOTO_MAX_BYTES + 100_000) return Response.json({ error: "too_large" }, { status: 413 });
  let form: FormData;
  try { form = await req.formData(); } catch { return Response.json({ error: "empty" }, { status: 400 }); }
  const file = form.get("photo");
  if (!(file instanceof File)) return Response.json({ error: "empty" }, { status: 400 });
  const caption = typeof form.get("caption") === "string" ? (form.get("caption") as string) : "";
  try {
    const out = await uploadJobPhoto({
      store: getCompanyCamStore(), client: getCompanyCamClient(), jobId,
      bytes: new Uint8Array(await file.arrayBuffer()), type: file.type, caption,
      handoffUrl: (t) => publicUrl(`/api/photo-handoff/${t}`, req).toString(),
    });
    return Response.json(out);
  } catch (e) {
    if (e instanceof UploadError) return Response.json({ error: e.code }, { status: STATUS[e.code] ?? 400 });
    throw e;
  }
}
