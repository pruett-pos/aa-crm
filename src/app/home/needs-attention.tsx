import Link from "next/link";
import { en } from "@/i18n/en.ts";
import type { AttentionGroup } from "@/lib/home/selection.ts";
import { JobLine } from "./job-line.tsx";

/** Admin, accounting and Production Manager home. Every group shows even when empty, with a sentence on what will appear. */
const QUEUE_TAB: Record<string, string> = { invoicesPastDue: "payments", depreciation: "depreciation", syncErrors: "sync" };
/** Groups whose title opens their own page, for every role that has the group. */
const GROUP_PAGE: Record<string, string> = { receiptsToReview: "/receipts", receiptsOverdue: "/receipts" };

export function NeedsAttention({ groups, showQueues = false }: { groups: AttentionGroup[]; showQueues?: boolean }) {
  const total = groups.reduce((s, g) => s + g.count, 0);
  return (
    <>
      <h1>{en.home.needsAttention}</h1>
      {total === 0 && <p className="ok" role="status">{en.home.allClear}</p>}
      <div className="home-columns">
        {groups.map((g) => (
          <section key={g.key} className="panel home-group" aria-labelledby={`g-${g.key}`}>
            <h2 id={`g-${g.key}`}>{GROUP_PAGE[g.key] ? <Link href={GROUP_PAGE[g.key]}>{g.title}</Link> : QUEUE_TAB[g.key] && showQueues ? <Link href={`/queues?tab=${QUEUE_TAB[g.key]}`}>{g.title}</Link> : g.title} <span className={g.count ? "badge count-on" : "badge"}>{g.count}</span></h2>
            {g.count === 0 ? (
              <p className="muted">{g.empty}</p>
            ) : (
              <ul className="job-list">
                {g.items.map((i) => (
                  <li key={i.key}>
                    <JobLine href={i.href} title={i.title} subtitle={i.subtitle} note={i.note} stage={i.stage} step={i.nextStep} flagged={i.flagged} />
                  </li>
                ))}
                {g.hiddenCount > 0 && <li className="muted">{en.home.moreNotShown(g.hiddenCount)}</li>}
              </ul>
            )}
          </section>
        ))}
      </div>
    </>
  );
}
