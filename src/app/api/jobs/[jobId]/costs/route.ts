import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { auditCosts, getCostStore } from "@/lib/costs/index.ts";
import { addCost, costView } from "@/lib/costs/logic.ts";
import { costErrorResponse } from "@/lib/costs/http.ts";
import { ManualCostSchema } from "@/lib/costs/schema.ts";

type Ctx = { params: Promise<{ jobId: string }> };

// Roles: admin, accounting, the job's PM (everything), the job's own estimator (totals only). Crew and CSRs get 403.
export async function GET(_req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "accounting", "production_manager", "estimator");
  if (!check.ok) return check.response;
  const { jobId } = await params;
  try {
    return Response.json(await costView(getCostStore(), check.user, jobId));
  } catch (e) {
    return costErrorResponse(e);
  }
}

// Add a cost by hand: multipart with `data` (JSON: fields, division, kind) and an optional `file` (PDF or image).
// Roles: admin, accounting, or the job's PM.
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "accounting", "production_manager");
  if (!check.ok) return check.response;
  if (!allow(`cost:${check.user.id}`, 60, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  if (Number(req.headers.get("content-length") ?? 0) > 11 * 1024 * 1024) return Response.json({ error: "too_large" }, { status: 413 });
  const { jobId } = await params;
  const form = await req.formData().catch(() => null);
  if (!form) return Response.json({ error: "invalid_body" }, { status: 400 });
  let json: unknown = null;
  try { json = JSON.parse(String(form.get("data") ?? "")); } catch { /* falls through to invalid_body */ }
  const parsed = ManualCostSchema.safeParse(json);
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  const f = form.get("file");
  const file = f instanceof File && f.size > 0 ? { data: new Uint8Array(await f.arrayBuffer()), mime: f.type, name: f.name.slice(0, 120) || "receipt" } : null;
  try {
    const r = await addCost(getCostStore(), check.user, jobId, { ...parsed.data, file }, auditCosts);
    return Response.json(r, { status: 201 });
  } catch (e) {
    return costErrorResponse(e);
  }
}
