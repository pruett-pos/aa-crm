import { en } from "@/i18n/en.ts";
import type { Appointment } from "@/lib/home/service.ts";
import { mapsUrl, telUrl } from "./job-line.tsx";
import Link from "next/link";
import { StageBadge } from "@/app/stage-badge.tsx";

const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/** Today's appointments in time order: time, type, customer, tap-to-call phone and tap-to-navigate address. */
export function AppointmentList({ items, empty, showEstimator = false }: { items: Appointment[]; empty: string; showEstimator?: boolean }) {
  if (items.length === 0) return <p className="muted">{empty}</p>;
  return (
    <ul className="job-list">
      {items.map((a) => (
        <li key={a.jobId} className="appt">
          <p className="appt-head">
            <strong className="appt-time">{a.timeLabel}</strong> <span className="badge">{en.home.appointmentTypes[a.type]}</span>
          </p>
          <p className="appt-who">
            <Link href={`/jobs/${a.jobId}`} className="tap">{en.jobs.number} {a.jobNumber}: {a.customerName}</Link> <StageBadge stage={a.stage} />
          </p>
          {showEstimator && <p className="muted">{a.estimatorName ? en.home.csr.assignedTo(a.estimatorName) : en.home.csr.unassigned}</p>}
          {a.aerial && (
            <p className="appt-aerial">
              <Link href={`/jobs/${a.jobId}`}>
                {en.aerial.myDay(`${(a.aerial.squaresX10 / 10).toFixed(1)}`, money(a.aerial.lowCents), money(a.aerial.highCents), en.aerial.confidences[a.aerial.confidence].toLowerCase())}
              </Link>
            </p>
          )}
          <p className="appt-actions">
            <a className="tap action-link" href={mapsUrl(a.address)}>{en.home.estimator.navigate}: {a.address}</a>
            {a.phone && <a className="tap action-link" href={telUrl(a.phone)}>{en.home.estimator.call}: {a.phone}</a>}
          </p>
        </li>
      ))}
    </ul>
  );
}
