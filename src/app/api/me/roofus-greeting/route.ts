import { ROLES } from "@/lib/auth/roles.ts";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { markGreetingSeen, prismaRoofusStore } from "@/lib/roofus/index.ts";

// Any signed-in role closes their own card for today. The server decides which company-time day that is.
export async function POST() {
  const check = await requireRole(...ROLES);
  if (!check.ok) return check.response;
  if (!allow(`roofus-seen:${check.user.id}`, 60, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  await markGreetingSeen(prismaRoofusStore(), check.user.id, new Date());
  return Response.json({ ok: true });
}
