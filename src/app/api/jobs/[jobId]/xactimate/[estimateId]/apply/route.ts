import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { DIVISIONS } from "@/lib/leads/types.ts";
import { xactimateDeps } from "@/lib/xactimate/index.ts";
import { xactimateErrorResponse } from "@/lib/xactimate/http.ts";
import { applyEstimate } from "@/lib/xactimate/service.ts";

type Ctx = { params: Promise<{ jobId: string; estimateId: string }> };

const cents = z.number().int().min(0).max(1_000_000_000);
const maybeCents = cents.nullable();
const Line = z.object({
  lineNo: z.number().int().min(0).max(100_000).nullable(),
  section: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(500),
  quantity: z.number().finite().positive().max(1_000_000),
  unit: z.string().trim().min(1).max(8),
  unitPriceCents: cents, taxCents: cents, opCents: cents, rcvCents: cents, depreciationCents: cents, acvCents: cents,
  note: z.string().max(500).nullable(),
});
const Item = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("material"), productId: z.string().max(64), factor: z.number().finite() }),
  z.object({ kind: z.literal("labor"), description: z.string().max(200), unit: z.string().max(8), unitCostCents: z.number().int(), factor: z.number().finite() }),
]);
const Body = z.object({
  estimateName: z.string().max(200),
  claimNumber: z.string().max(60).nullable(),
  summary: z.object({
    lineItemTotalCents: maybeCents, materialTaxCents: maybeCents, overheadCents: maybeCents, profitCents: maybeCents,
    rcvCents: maybeCents, depreciationCents: maybeCents, acvCents: maybeCents, deductibleCents: maybeCents,
    netClaimCents: z.number().int().min(-1_000_000_000).max(1_000_000_000).nullable(),
  }),
  lines: z.array(Line).min(1).max(500),
  mappings: z.array(z.object({ matchKey: z.string().max(300), items: z.array(Item).max(10), noCost: z.boolean() })).max(500),
  sectionTrades: z.array(z.object({ matchKey: z.string().max(300), division: z.enum(DIVISIONS) })).max(50),
  acknowledgeMismatches: z.boolean(),
  replaceHandBuilt: z.boolean(),
});

// Roles: admin, or the job's own estimator (checked again in the service). Applies the reviewed estimate: the insurance
// claim figures, the carrier-priced scope per trade, the remembered mappings, and a supplement for a revised estimate.
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  if (!allow(`xactimate-apply:${check.user.id}`, 60, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  const { jobId, estimateId } = await params;
  try {
    return Response.json(await applyEstimate(xactimateDeps(), check.user, jobId, estimateId, parsed.data));
  } catch (e) {
    return xactimateErrorResponse(e);
  }
}
