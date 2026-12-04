import Link from "next/link";
import { crewStrings, type CrewStrings } from "@/i18n/crew.ts";
import type { HomeView } from "@/lib/home/service.ts";
import { mapsUrl } from "./job-line.tsx";

type Day = Extract<HomeView, { kind: "crew" }>["today"][number];

// Crew leaders see the address, trade, status and date only: no customer and no money.
function Trades({ items, empty, t }: { items: Day[]; empty: string; t: CrewStrings }) {
  if (items.length === 0) return <p className="muted">{empty}</p>;
  return (
    <ul className="job-list">
      {items.map((r) => (
        <li key={`${r.jobId}-${r.division}`} className="appt">
          <p className="appt-head">
            <Link href={`/jobs/${r.jobId}`} className="tap">{t.home.job} {r.jobNumber}: {t.divisions[r.division]}</Link>{" "}
            <span className="badge">{(t.tradeStatus as Record<string, string>)[r.status] ?? ""}</span>
          </p>
          {r.installDate && <p className="muted">{r.late ? t.home.late(r.installDate) : r.installDate}</p>}
          <p className="appt-actions"><a className="tap action-link" href={mapsUrl(r.address)}>{t.home.navigate}: {r.address}</a></p>
        </li>
      ))}
    </ul>
  );
}

export function CrewToday({ view, lang }: { view: Extract<HomeView, { kind: "crew" }>; lang?: string }) {
  const t = crewStrings(lang);
  const h = t.home;
  return (
    <>
      <h1>{h.title}</h1>
      <section className="panel"><h2>{h.today}</h2><Trades items={view.today} empty={h.todayEmpty} t={t} /></section>
      <section className="panel"><h2>{h.week}</h2><Trades items={view.thisWeek} empty={h.weekEmpty} t={t} /></section>
    </>
  );
}
