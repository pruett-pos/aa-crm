import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { xactimateDeps } from "@/lib/xactimate/index.ts";
import { xactimateErrorResponse } from "@/lib/xactimate/http.ts";
import { MAX_PDF_BYTES, importEstimate } from "@/lib/xactimate/service.ts";

type Ctx = { params: Promise<{ jobId: string }> };

// Roles: admin, or the job's own estimator (checked again in the service), on insurance jobs only.
// Upload an Xactimate PDF: it is kept on the job, read, and saved as a draft for review. Nothing else changes yet.
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  if (!allow(`xactimate-upload:${check.user.id}`, 30, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_PDF_BYTES + 64 * 1024) return Response.json({ error: "too_large", message: "The PDF is larger than 15 MB" }, { status: 413 });
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return Response.json({ error: "invalid_body", message: "Choose the Xactimate PDF" }, { status: 400 });
  if (file.size > MAX_PDF_BYTES) return Response.json({ error: "too_large", message: "The PDF is larger than 15 MB" }, { status: 413 });
  try {
    const est = await importEstimate(xactimateDeps(), check.user, {
      jobId: (await params).jobId, fileName: file.name, bytes: new Uint8Array(await file.arrayBuffer()),
    });
    return Response.json({ estimateId: est.id, revision: est.revision }, { status: 201 });
  } catch (e) {
    return xactimateErrorResponse(e);
  }
}
