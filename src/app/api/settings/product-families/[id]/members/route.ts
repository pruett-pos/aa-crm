import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { familyDeps } from "@/lib/catalog/family-deps.ts";
import { catalogErrorResponse } from "@/lib/catalog/http.ts";
import { addMembers, removeMembers } from "@/lib/catalog/families.ts";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ action: z.enum(["add", "remove"]), productIds: z.array(z.string().max(64)).min(1).max(200) });

// Role: admin only. Add colors (products) to a family or take them out. A product joins only with the family's unit and
// only if it is in no other family.
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  if (!allow(`catalog:${check.user.id}`, 120, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  const id = (await params).id;
  try {
    const d = familyDeps(check.user);
    const family = parsed.data.action === "add" ? await addMembers(d, id, parsed.data.productIds) : await removeMembers(d, id, parsed.data.productIds);
    return Response.json({ family });
  } catch (e) {
    return catalogErrorResponse(e);
  }
}
