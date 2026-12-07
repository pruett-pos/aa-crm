import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { auditCosts, getCostStore } from "@/lib/costs/index.ts";
import { applyReceipt, closeReceipt, reallocate, voidReceipt } from "@/lib/costs/logic.ts";
import { costErrorResponse } from "@/lib/costs/http.ts";
import { ReceiptActionSchema } from "@/lib/costs/schema.ts";

type Ctx = { params: Promise<{ id: string }> };

// A reviewer's action on a receipt.
// Waiting receipts (apply, split, not a job cost, void): admin, accounting, and PMs of its trade (any PM when unknown).
// Applied receipts (move or split again, void): admin and accounting only. The logic checks each of these.
export async function PATCH(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "accounting", "production_manager");
  if (!check.ok) return check.response;
  if (!allow(`receipt:${check.user.id}`, 120, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const { id } = await params;
  const parsed = ReceiptActionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  const store = getCostStore();
  const a = parsed.data;
  try {
    switch (a.action) {
      case "apply": await applyReceipt(store, check.user, id, { fields: a.fields, parts: a.parts }, auditCosts); break;
      case "not_a_job_cost": await closeReceipt(store, check.user, id, "not_a_job_cost", a.note ?? null, auditCosts); break;
      case "void": await closeReceipt(store, check.user, id, "void", a.note ?? null, auditCosts); break;
      case "reallocate": await reallocate(store, check.user, id, a.parts, auditCosts); break;
      case "void_applied": return Response.json(await voidReceipt(store, check.user, id, a.reason, auditCosts));
    }
    return Response.json({ ok: true });
  } catch (e) {
    return costErrorResponse(e);
  }
}
