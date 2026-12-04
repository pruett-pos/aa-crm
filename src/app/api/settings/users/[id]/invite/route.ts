import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { getUserAdminStore } from "@/lib/users/index.ts";
import { userErrorResponse } from "@/lib/users/http.ts";
import { inviteUser } from "@/lib/users/service.ts";
import { sendInviteEmail } from "@/integrations/resend/index.ts";
import { publicUrl } from "@/lib/public-url.ts";

// Role: admin only. "Resend invite": emails the welcome again. A failed email is reported in the answer, not thrown.
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  if (!allow(`invite:${check.user.id}`, 30, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const { id } = await ctx.params;
  try {
    const r = await inviteUser(getUserAdminStore(), check.user, id, { send: sendInviteEmail, loginUrl: publicUrl("/login", req).toString() });
    return Response.json({ user: r.user, invite: { sent: r.sent } });
  } catch (e) {
    return userErrorResponse(e);
  }
}
