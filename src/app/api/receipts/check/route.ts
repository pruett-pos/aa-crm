import { requireRole } from "@/lib/auth/index.ts";
import { recordAudit } from "@/lib/audit/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { runReceiptAgent } from "@/lib/costs/agent.ts";
import { agentOffReason, getAgentStore, realAgentDeps } from "@/lib/costs/agent-index.ts";

// Role: admin only, for both. GET = whether the receipt agent is set up and how its last pass went.
// POST = "Check billing inbox now": one pass of at most 10 messages.
export async function GET() {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  return Response.json({ off: agentOffReason(), lastRun: await getAgentStore().latestRun() });
}

export async function POST() {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  if (!allow(`receipts-check:${check.user.id}`, 10, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const off = agentOffReason();
  const deps = off ? null : realAgentDeps();
  if (!deps) return Response.json({ error: "agent_off", reason: off ?? "not set up" }, { status: 409 });
  const r = await runReceiptAgent(deps, { trigger: "manual", userId: check.user.id, limit: 10 });
  if (r.status === "busy") return Response.json({ error: "agent_running" }, { status: 409 });
  const c = r.counts;
  await recordAudit(check.user, {
    action: "receipts.checked", entityType: "receipt_agent_run", entityId: r.runId,
    summary: `Checked the billing inbox by hand: ${c.messages} messages, ${c.applied} applied, ${c.needsReview} to review`,
    details: { status: r.status, ...c },
  });
  return Response.json({ status: r.status, counts: c });
}
