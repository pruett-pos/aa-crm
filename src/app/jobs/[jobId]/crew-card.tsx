import Link from "next/link";
import type { CrewStrings } from "@/i18n/crew.ts";
import type { CrewCard as Card } from "@/lib/crew/card.ts";
import { mapsUrl } from "@/app/home/job-line.tsx";
import { CrewPhotos } from "./crew-photos.tsx";

const telUrl = (phone: string) => `tel:${phone.replace(/[^\d+]/g, "")}`;

/** The crew leader's page for a job, phone first: big tap targets, the crew's language, no prices and no customer phone. */
export function CrewCard({ card, t }: { card: Card; t: CrewStrings }) {
  const trade = (d: string) => (t.divisions as Record<string, string>)[d] ?? d;
  const status = (s: string) => (t.tradeStatus as Record<string, string>)[s] ?? s;
  return (
    <div className="crew-card field-work">
      <p className="noprint"><Link href="/" className="tap">{t.job.back}</Link></p>
      <h1>{t.job.title(card.job.jobNumber)}</h1>

      <section className="panel">
        <p className="tap-row"><a className="button big" href={mapsUrl(card.job.address)}>{t.job.navigate}: {card.job.address}</a></p>
        <dl>
          {card.job.customerName && <div><dt>{t.job.customer}</dt><dd>{card.job.customerName}</dd></div>}
          {card.estimator && (
            <div>
              <dt>{t.job.estimator}</dt>
              <dd>
                {card.estimator.name}
                {card.estimator.phone
                  ? <> <a className="button big" href={telUrl(card.estimator.phone)}>{t.job.callEstimator}: {card.estimator.phone}</a></>
                  : <span className="muted"> · {t.job.noEstimatorPhone}</span>}
              </dd>
            </div>
          )}
        </dl>
      </section>

      {card.trades.map((tr) => (
        <section className="panel trade-block" key={tr.division}>
          <h2>{trade(tr.division)} <span className="badge">{status(tr.status)}</span></h2>
          <p className="muted">{t.job.installOn}: {tr.installDate ?? t.job.noDate}</p>

          <h3 className="small-heading">{t.job.scopeSummary}</h3>
          <p>{tr.packageTitle ?? <span className="muted">{t.job.noPackage}</span>}</p>

          <h3 className="small-heading">{t.job.materials}</h3>
          {tr.materials.length === 0 ? <p className="muted">{t.job.noMaterials}</p> : (
            <ul className="plain">
              {tr.materials.map((m, i) => (
                <li key={i}>
                  <strong>{m.quantity} {m.unit}</strong> {m.description}{m.sku && <span className="muted"> ({m.sku})</span>}
                  {m.needsPick ? <>{" · "}<span className="warn">{t.job.noColor}</span></> : m.color && <>{" · "}{m.color}</>}
                  {m.specialOrder && <span className="badge"> {t.job.specialOrder}</span>}
                </li>
              ))}
            </ul>
          )}

          <h3 className="small-heading">{t.job.tasks}</h3>
          {!tr.workOrder ? <p className="muted">{t.job.noWorkOrder}</p> : (
            <>
              <ul className="plain">
                {tr.workOrder.tasks.map((k, i) => (
                  <li key={i}>
                    {k.description} <span className="muted">({k.quantity} {k.unit})</span>
                    {k.note && <div className="muted small-text">{k.note}</div>}
                  </li>
                ))}
              </ul>
              {tr.workOrder.notes && <><h3 className="small-heading">{t.job.workOrderNotes}</h3><p>{tr.workOrder.notes}</p></>}
            </>
          )}
        </section>
      ))}

      <CrewPhotos jobId={card.job.id} t={t} />

      <p className="noprint"><Link className="button big" href={`/jobs/${card.job.id}/production`}>{t.job.production}</Link></p>
      {card.inCloseout && <p className="noprint"><Link className="button big" href={`/jobs/${card.job.id}/closeout`}>{t.job.closeout}</Link></p>}
    </div>
  );
}
