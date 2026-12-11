import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { xactimateDeps } from "@/lib/xactimate/index.ts";
import { xactimateErrorResponse } from "@/lib/xactimate/http.ts";
import { deleteMappingAsAdmin, saveMappingAsAdmin } from "@/lib/xactimate/service.ts";

const Item = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("material"), productId: z.string().max(64), factor: z.number().finite() }),
  z.object({ kind: z.literal("labor"), description: z.string().max(200), unit: z.string().max(8), unitCostCents: z.number().int(), factor: z.number().finite() }),
]);
const Body = z.object({ description: z.string().max(300), unit: z.string().max(8).nullable(), items: z.array(Item).max(10), noCost: z.boolean() });

// Roles: admin only. The remembered Xactimate line -> A&A cost mappings.
export async function GET() {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  const d = xactimateDeps();
  const [mappings, products, laborRates] = await Promise.all([d.store.listMappings(), d.store.listProducts(), d.store.laborRates()]);
  return Response.json({ mappings, products: products.map((p) => ({ id: p.id, name: p.name, unit: p.unit, active: p.active !== false })), laborRates });
}

export async function PUT(req: Request) {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  try {
    return Response.json(await saveMappingAsAdmin(xactimateDeps(), check.user, parsed.data));
  } catch (e) {
    return xactimateErrorResponse(e);
  }
}

export async function DELETE(req: Request) {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  const key = new URL(req.url).searchParams.get("key");
  if (!key || key.length > 300) return Response.json({ error: "invalid_body" }, { status: 400 });
  try {
    await deleteMappingAsAdmin(xactimateDeps(), check.user, key);
    return new Response(null, { status: 204 });
  } catch (e) {
    return xactimateErrorResponse(e);
  }
}
