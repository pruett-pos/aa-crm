import { en } from "@/i18n/en.ts";
import type { AttentionGroup } from "@/lib/home/selection.ts";
import { JobLine } from "./job-line.tsx";

/** Admin, accounting and Production Manager home. Every group shows even when empty, with a sentence on what will appear. */
export function NeedsAttention({ groups }: { groups: AttentionGroup[] }) {
  const total = groups.reduce((s, g) => s + g.count, 0);
  return (
    <>
      <h1>{en.home.needsAttention}</h1>
      {total === 0 && <p className="ok" role="status">{en.home.allClear}</p>}
      <div className="home-columns">
        {groups.map((g) => (
          <section key={g.key} className="panel home-group" aria-labelledby={`g-${g.key}`}>
            <h2 id={`g-${g.key}`}>{g.title} <span className={g.count ? "badge count-on" : "badge"}>{g.count}</span></h2>
            {g.count === 0 ? (
              <p className="muted">{g.empty}</p>
            ) : (
              <ul className="job-list">
                {g.items.map((i) => (
                  <li key={i.key}>
                    <JobLine href={i.href} title={i.title} subtitle={i.subtitle} note={i.note} stage={i.stage} step={i.nextStep} />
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
