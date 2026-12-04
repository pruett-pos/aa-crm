import Link from "next/link";
import { en } from "@/i18n/en.ts";
import type { HomeView } from "@/lib/home/service.ts";
import { mapsUrl } from "./job-line.tsx";

type Day = Extract<HomeView, { kind: "crew" }>["today"][number];

// Crew leaders see the address, trade, status and date only: no customer and no money.
function Trades({ items, empty }: { items: Day[]; empty: string }) {
  if (items.length === 0) return <p className="muted">{empty}</p>;
  return (
    <ul className="job-list">
      {items.map((r) => (
        <li key={`${r.jobId}-${r.division}`} className="appt">
          <p className="appt-head">
            <Link href={`/jobs/${r.jobId}`} className="tap">{en.jobs.number} {r.jobNumber}: {en.leads.divisionNames[r.division]}</Link>{" "}
            <span className="badge">{en.jobOverview.tradeStatus[r.status as keyof typeof en.jobOverview.tradeStatus] ?? ""}</span>
          </p>
          {r.installDate && <p className="muted">{r.late ? en.home.crew.late(r.installDate) : r.installDate}</p>}
          <p className="appt-actions"><a className="tap action-link" href={mapsUrl(r.address)}>{en.home.crew.navigate}: {r.address}</a></p>
        </li>
      ))}
    </ul>
  );
}

export function CrewToday({ view }: { view: Extract<HomeView, { kind: "crew" }> }) {
  const t = en.home.crew;
  return (
    <>
      <h1>{t.title}</h1>
      <section className="panel"><h2>{t.today}</h2><Trades items={view.today} empty={t.todayEmpty} /></section>
      <section className="panel"><h2>{t.week}</h2><Trades items={view.thisWeek} empty={t.weekEmpty} /></section>
    </>
  );
}
