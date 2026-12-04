import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { loadQueuesFor } from "@/lib/queues/index.ts";
import { canSeeQueues, parseQueueKey, QUEUE_KEYS } from "@/lib/queues/selection.ts";
import { en } from "@/i18n/en.ts";
import { QueueList } from "./queues-client.tsx";

type SP = { tab?: string; page?: string };

export default async function QueuesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!canSeeQueues(user.role)) redirect("/");
  const sp = await searchParams;
  const tab = parseQueueKey(sp.tab);
  const page = Math.max(0, Math.min(1000, Number.parseInt(sp.page ?? "0", 10) || 0));
  const queues = await loadQueuesFor(user, page);
  const current = queues.find((q) => q.key === tab)!;
  return (
    <div>
      <h1>{en.queues.title}</h1>
      <p className="muted">{en.queues.intro}</p>
      <nav className="tabs" aria-label={en.queues.title}>
        {QUEUE_KEYS.map((k) => {
          const q = queues.find((x) => x.key === k)!;
          return (
            <Link key={k} href={`/queues?tab=${k}`} className={k === tab ? "tab active" : "tab"} aria-current={k === tab ? "page" : undefined}>
              {q.title} <span className={q.count ? "badge count-on" : "badge"}>{q.count}</span>
            </Link>
          );
        })}
      </nav>
      <QueueList queue={current} />
      <p>
        {page > 0 && <Link href={`/queues?tab=${tab}&page=${page - 1}`}>{en.queues.previous}</Link>}{" "}
        {current.hiddenCount > 0 && <Link href={`/queues?tab=${tab}&page=${page + 1}`}>{en.queues.next}</Link>}
      </p>
    </div>
  );
}
