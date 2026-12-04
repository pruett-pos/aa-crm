import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { getQueueStore } from "@/lib/queues/index.ts";
import { logFollowUp, QueueError } from "@/lib/queues/service.ts";

type Ctx = { params: Promise<{ jobId: string }> };
const Body = z.object({ note: z.string().max(2000) });
const STATUS = { forbidden: 403, not_found: 404, wrong_stage: 409, note_invalid: 400 } as const;

// Roles: admin and accounting. Only while the job is waiting on depreciation.
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "accounting");
  if (!check.ok) return check.response;
  if (!allow(`followup:${check.user.id}`, 60, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  const { jobId } = await params;
  try {
    await logFollowUp(getQueueStore(), { id: check.user.id, role: check.user.role }, jobId, parsed.data.note);
    return Response.json({ ok: true }, { status: 201 });
  } catch (e) {
    if (e instanceof QueueError) return Response.json({ error: e.code }, { status: STATUS[e.code] });
    throw e;
  }
}
