import Link from "next/link";
import { en } from "@/i18n/en.ts";
import type { MaterialReminder } from "@/lib/production/material-reminders.ts";

const t = en.home.materialLists;
const shortDate = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" }).format(d);
const amber = (r: MaterialReminder) => (r.level === "normal" ? "" : " amber");

/** The estimator's "Material lists to complete" card at the top of their home screen. Nothing when there are none. */
export function MaterialListsCard({ items }: { items: MaterialReminder[] }) {
  if (items.length === 0) return null;
  const any = items.some((r) => r.level !== "normal");
  return (
    <section className={`panel reminder-panel${any ? " amber" : ""}`} aria-labelledby="matlists-h">
      <h2 id="matlists-h">{t.title} ({items.length})</h2>
      <p className="muted small-text">{t.help}</p>
      <ul className="job-list">
        {items.map((r) => (
          <li key={r.jobId}>
            <p>
              <strong>{en.jobs.number} {r.jobNumber}: {r.customerName}</strong><br />
              <span className="muted">{r.address} · {t.signed(shortDate(r.signedAt))}</span><br />
              <span className={`reminder${amber(r)}`}>{t.itemsLeft(r.itemsLeft)}{r.daysOpen > 0 ? ` · ${t.openFor(r.daysOpen)}` : ""}</span>
            </p>
            <Link className="button" href={r.href}>{t.complete}</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The job page banner, for admin and the job's own estimator. */
export function MaterialListBanner({ reminder }: { reminder: MaterialReminder | undefined }) {
  if (!reminder) return null;
  return (
    <div className={`panel reminder-panel${amber(reminder)}`} role="status">
      <strong className={`reminder${amber(reminder)}`}>{t.banner(reminder.itemsLeft)}</strong>
      <span className="muted small-text"> · {t.openFor(reminder.daysOpen)}</span>{" "}
      <Link className="button small" href={reminder.href}>{t.complete}</Link>
    </div>
  );
}
