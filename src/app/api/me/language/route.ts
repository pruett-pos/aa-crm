import { z } from "zod";
import { ROLES } from "@/lib/auth/roles.ts";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { getDb } from "@/lib/db.ts";

const Body = z.object({ lang: z.enum(["en", "ru"]) });

// Any signed-in role may change their own language for the crew screens.
export async function POST(req: Request) {
  const check = await requireRole(...ROLES);
  if (!check.ok) return check.response;
  if (!allow(`lang:${check.user.id}`, 30, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  await getDb().user.update({ where: { id: check.user.id }, data: { preferredLang: parsed.data.lang } });
  return Response.json({ lang: parsed.data.lang });
}
