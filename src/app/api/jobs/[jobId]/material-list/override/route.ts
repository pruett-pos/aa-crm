import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { recordAudit } from "@/lib/audit/index.ts";
import { getProductionStore } from "@/lib/production/index.ts";
import { overrideMaterialList } from "@/lib/production/logic.ts";
import { productionErrorResponse } from "@/lib/production/http.ts";

type Ctx = { params: Promise<{ jobId: string }> };
const Body = z.object({ division: z.string().max(40), reason: z.string().max(600) });

// Roles: admin only. Let one trade's materials order, work order and crew confirmation go ahead while some "any color"
// lines still have no color SKU picked. The reason is required and kept in the audit log.
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  if (!allow(`material-override:${check.user.id}`, 30, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const { jobId } = await params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  try {
    const r = await overrideMaterialList(
      getProductionStore(),
      { actor: { id: check.user.id, role: check.user.role }, jobId, division: parsed.data.division, reason: parsed.data.reason },
      (entry) => recordAudit({ id: check.user.id, email: check.user.email }, entry),
    );
    return Response.json(r);
  } catch (e) {
    return productionErrorResponse(e);
  }
}
