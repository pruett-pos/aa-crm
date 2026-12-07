import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { getCostStore } from "@/lib/costs/index.ts";
import { agentOffReason, getAgentStore } from "@/lib/costs/agent-index.ts";
import { canSeeReviewQueue, toReminder, visibleReceipts } from "@/lib/costs/review-reminders.ts";
import { en } from "@/i18n/en.ts";
import { CheckNow, ReceiptCard } from "./receipts-client.tsx";

// The review queue for supplier receipts the agent could not place by itself.
// Admin and accounting see every receipt; a Production Manager sees receipts on their trades plus those with no trade yet.
export default async function ReceiptsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!canSeeReviewQueue(user.role)) redirect("/");
  const store = getCostStore();
  const now = new Date();
  const [rows, pmDivisions] = await Promise.all([
    store.receiptsToReview(),
    user.role === "production_manager" ? store.pmDivisions(user.id) : Promise.resolve([]),
  ]);
  const mine = visibleReceipts(rows, user, pmDivisions);
  const admin = user.role === "admin";
  const lastRun = admin ? await getAgentStore().latestRun().catch(() => null) : null;
  return (
    <div>
      <h1>{en.receipts.title}</h1>
      <p className="muted">{en.receipts.help}</p>
      {admin && <CheckNow off={agentOffReason()} lastRun={lastRun ? { at: (lastRun.finishedAt ?? lastRun.startedAt).toISOString(), status: lastRun.status } : null} />}
      {mine.length === 0 ? (
        <p className="muted">{en.receipts.empty}</p>
      ) : (
        mine.map((r) => {
          const rem = toReminder(r, now);
          return <ReceiptCard key={r.id} receipt={r} daysWaiting={rem.daysWaiting} overdue={rem.overdue} />;
        })
      )}
    </div>
  );
}
