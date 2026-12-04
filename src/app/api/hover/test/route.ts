import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { getDb } from "@/lib/db.ts";
import { checkHoverAssignment } from "@/lib/hover/assignee.ts";
import { connectingAdminEmail, getHoverDirectory } from "@/lib/hover/index.ts";

// Role: admin only. "Test Hover job creation": the same user lookup a real job uses, with NO job created. The user list is read fresh
// (the five-minute cache is cleared) so a user just added in Hover shows up. Nothing here is written anywhere.
export async function POST() {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  if (!allow(`hover-test:${check.user.id}`, 10, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const directory = getHoverDirectory();
  if (!directory) return Response.json({ error: "not_configured" }, { status: 503 });
  directory.clear();
  const estimators = await getDb().user.findMany({ where: { role: "estimator", active: true }, select: { fullName: true, email: true }, orderBy: { fullName: "asc" } });
  const result = await checkHoverAssignment(directory, {
    connectingEmail: await connectingAdminEmail(),
    estimators: estimators.map((e) => ({ name: e.fullName, email: e.email })),
  });
  return Response.json(result);
}
