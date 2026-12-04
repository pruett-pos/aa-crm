import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { canManageProject } from "@/lib/companycam/logic.ts";
import { getHoverLinkStore, hoverEnsureDeps } from "@/lib/hover/index.ts";
import { ensureHoverJob } from "@/lib/hover/link.ts";
import { hoverFallback, hoverLinks } from "@/lib/links/open.ts";

type Ctx = { params: Promise<{ jobId: string }> };
const Body = z.object({ action: z.enum(["open", "retry"]) });

// Roles: admin and the job's own estimator open (creating the Hover job first when there is none) and retry; accounting may only retry
// (the sync-errors queue). Creating a Hover job here only ever makes a Capture Only job: nothing paid is ordered.
export async function POST(req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "estimator", "accounting");
  if (!check.ok) return check.response;
  if (!allow(`hover:${check.user.id}`, 30, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  const { jobId } = await params;
  const store = getHoverLinkStore();
  const job = await store.getJob(jobId);
  if (!job) return Response.json({ error: "not_found" }, { status: 404 });
  const actor = { id: check.user.id, role: check.user.role };
  const allowed = actor.role === "accounting" ? parsed.data.action === "retry" : canManageProject(actor, { estimatorId: job.estimatorId });
  if (!allowed) return Response.json({ error: "forbidden" }, { status: 403 });

  // A person pressing the button doesn't wait out the automatic backoff.
  const r = await ensureHoverJob(hoverEnsureDeps(), jobId, { force: true });
  // "Open in Hover" never just fails: when the CRM cannot create or find the Hover job, the person is sent to Hover's own page to
  // add it by hand (the next press matches it by address and links it). A retry from the sync-errors queue still reports the failure.
  const fallback = (reason: "not_configured" | "service_error", kind?: string) =>
    Response.json({ ok: true, fallback: hoverFallback(reason, kind) });
  if (r.status === "not_configured") return parsed.data.action === "open" ? fallback("not_configured") : Response.json({ error: "not_configured" }, { status: 503 });
  if (r.status === "error") return parsed.data.action === "open" ? fallback("service_error", r.kind) : Response.json({ error: "service_error", kind: r.kind }, { status: 502 });
  if (r.status === "skipped" && r.reason !== "busy") return Response.json({ error: r.reason }, { status: 409 });
  const after = await store.getJob(jobId);
  const links = after?.status === "linked" && after.hoverJobId ? hoverLinks(after.hoverJobId, after.webUrl) : null;
  if (!links) return Response.json({ error: "busy" }, { status: 409 });
  return Response.json({ ok: true, links });
}
