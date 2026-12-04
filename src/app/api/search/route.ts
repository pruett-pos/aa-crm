import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { ROLES } from "@/lib/auth/roles.ts";
import { getSearchStore } from "@/lib/search/index.ts";
import { searchFor } from "@/lib/search/logic.ts";

// Roles: everyone who can sign in. What each role finds is decided in searchFor (src/lib/search/logic.ts):
// crew leaders see only their own confirmed jobs, with no customer name or phone.
export async function GET(req: Request) {
  const check = await requireRole(...ROLES);
  if (!check.ok) return check.response;
  if (!allow(`gsearch:${check.user.id}`, 600, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const q = new URL(req.url).searchParams.get("q") ?? "";
  try {
    return Response.json({ hits: await searchFor(getSearchStore(), check.user, q) });
  } catch {
    return Response.json({ error: "search_failed" }, { status: 500 });
  }
}
