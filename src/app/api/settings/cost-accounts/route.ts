import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { auditCosts, getCostStore } from "@/lib/costs/index.ts";
import { costErrorResponse } from "@/lib/costs/http.ts";
import { setCostAccounts } from "@/lib/costs/logic.ts";
import { COST_KINDS, type CostKind } from "@/lib/costs/types.ts";

const Body = z.object({ accounts: z.partialRecord(z.enum(COST_KINDS as unknown as [CostKind, ...CostKind[]]), z.string().max(100)) });

// Role: admin only. The QuickBooks expense account for each kind of job cost (Settings > Job costs).
export async function GET() {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  return Response.json({ accounts: await getCostStore().costAccounts() });
}

export async function PUT(req: Request) {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  try {
    await setCostAccounts(getCostStore(), check.user, parsed.data.accounts, auditCosts);
    return Response.json({ accounts: await getCostStore().costAccounts() });
  } catch (e) {
    return costErrorResponse(e);
  }
}
