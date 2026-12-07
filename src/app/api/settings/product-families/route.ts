import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { familyDeps } from "@/lib/catalog/family-deps.ts";
import { catalogErrorResponse } from "@/lib/catalog/http.ts";
import { createFamily, listFamilyViews } from "@/lib/catalog/families.ts";

// Role: admin only. Product families: one product in several colors. The family price (the highest active member's
// cost) is worked out by the shared rule in rules.ts, never here.
export async function GET() {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  return Response.json({ families: await listFamilyViews(familyDeps(check.user).store) });
}

const Body = z.object({ name: z.string().max(200), unit: z.string().max(20), productIds: z.array(z.string().max(64)).max(200).default([]) });

export async function POST(req: Request) {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  if (!allow(`catalog:${check.user.id}`, 120, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  try {
    const f = await createFamily(familyDeps(check.user), { name: parsed.data.name, unit: parsed.data.unit }, check.user.id, parsed.data.productIds);
    return Response.json({ family: f }, { status: 201 });
  } catch (e) {
    return catalogErrorResponse(e);
  }
}
