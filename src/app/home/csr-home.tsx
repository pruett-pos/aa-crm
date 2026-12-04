import Link from "next/link";
import { en } from "@/i18n/en.ts";
import type { HomeView } from "@/lib/home/service.ts";
import { AppointmentList } from "./appointments.tsx";

export function CsrHome({ view }: { view: Extract<HomeView, { kind: "csr" }> }) {
  const t = en.home.csr;
  return (
    <>
      <Link href="/leads/new" className="next-step-btn new-call">{t.newCall}</Link>
      <p className="muted">{t.newCallHint}</p>
      <section className="panel">
        <h2>{t.appointments}</h2>
        <AppointmentList items={view.appointments} empty={t.appointmentsEmpty} showEstimator />
      </section>
      <section className="panel">
        <h2>{t.queue}</h2>
        {view.reviewQueueCount === 0 ? (
          <p className="muted">{t.queueEmpty}</p>
        ) : (
          <Link href="/leads/review" className="job-row home-item">
            <strong>{t.queueCount(view.reviewQueueCount)}</strong>
            <span className="muted">{en.home.notes.reviewQueueHint}</span>
          </Link>
        )}
      </section>
    </>
  );
}
