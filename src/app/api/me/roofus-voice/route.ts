import { z } from "zod";
import { ROLES } from "@/lib/auth/roles.ts";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { prismaRoofusStore, setRoofusVoice } from "@/lib/roofus/index.ts";

const Body = z.object({ on: z.boolean() });

// Any signed-in role turns their own Roofus voice on or off.
export async function POST(req: Request) {
  const check = await requireRole(...ROLES);
  if (!check.ok) return check.response;
  if (!allow(`roofus-voice:${check.user.id}`, 30, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  await setRoofusVoice(prismaRoofusStore(), check.user.id, parsed.data.on);
  return Response.json({ on: parsed.data.on });
}
