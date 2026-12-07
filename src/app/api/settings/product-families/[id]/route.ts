import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { familyDeps } from "@/lib/catalog/family-deps.ts";
import { catalogErrorResponse } from "@/lib/catalog/http.ts";
import { deleteFamily, updateFamily } from "@/lib/catalog/families.ts";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ name: z.string().max(200), unit: z.string().max(20), active: z.boolean().optional() });

// Role: admin only. Rename a family, change its unit (all its colors must use it) or switch it off; delete it when no
// scope or template uses it (its products just leave the family).
export async function PUT(req: Request, { params }: Ctx) {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  if (!allow(`catalog:${check.user.id}`, 120, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  try {
    return Response.json({ family: await updateFamily(familyDeps(check.user), (await params).id, parsed.data) });
  } catch (e) {
    return catalogErrorResponse(e);
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  if (!allow(`catalog:${check.user.id}`, 120, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  try {
    await deleteFamily(familyDeps(check.user), (await params).id);
    return Response.json({ ok: true });
  } catch (e) {
    return catalogErrorResponse(e);
  }
}
