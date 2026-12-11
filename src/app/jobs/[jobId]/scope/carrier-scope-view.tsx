import type { ScopeView } from "@/lib/scopes/service.ts";
import { en } from "@/i18n/en.ts";

const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const pct = (bps: number) => `${(bps / 100).toFixed(1)}%`;

/** A carrier-priced package (imported Xactimate estimate): read-only. Cost lines only reach roles that may see cost. */
export function CarrierScopeView({ scope }: { scope: ScopeView }) {
  const t = en.xactimate;
  const customer = scope.items.filter((i) => i.kind === "carrier");
  const cost = scope.items.filter((i) => i.kind !== "carrier");
  return (
    <div className="panel">
      <h2>{t.carrierScope}: {scope.title}</h2>
      <p className="muted small-text">{t.carrierScopeHelp}</p>
      <h3>{t.customerLines}</h3>
      <div className="table-scroll">
        <table className="lines">
          <thead><tr><th>{t.cols.description}</th><th className="num">{t.cols.quantity}</th><th>{t.cols.unit}</th><th className="num">{t.cols.unitPrice}</th><th className="num">{en.scope.salePrice}</th></tr></thead>
          <tbody>
            {customer.map((i, n) => (
              <tr key={n}><td>{i.description}</td><td className="num">{i.quantity}</td><td>{i.unit}</td><td className="num">{money(i.unitPriceCents)}</td><td className="num">{money(Math.round(i.quantity * i.unitPriceCents))}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {cost.length > 0 && scope.costCents !== undefined && (
        <>
          <h3>{t.costLines}</h3>
          <div className="table-scroll">
            <table className="lines">
              <thead><tr><th>{t.cols.description}</th><th className="num">{t.cols.quantity}</th><th>{t.cols.unit}</th><th className="num">{t.cols.cost}</th></tr></thead>
              <tbody>
                {cost.map((i, n) => (
                  <tr key={n}><td>{i.description}</td><td className="num">{i.quantity}</td><td>{i.unit ?? ""}</td><td className="num">{money(Math.round(i.quantity * (i.unitCostCents ?? 0)))}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <dl>
        <div><dt>{t.revenue}</dt><dd>{money(scope.saleCents)}</dd></div>
        {scope.costCents !== undefined && <div><dt>{t.cost}</dt><dd>{money(scope.costCents)}</dd></div>}
        {scope.marginBps !== undefined && <div><dt>{t.margin}</dt><dd>{pct(scope.marginBps)}</dd></div>}
        {scope.commissionRateBps !== undefined && <div><dt>{en.scope.commissionAdmin}</dt><dd>{pct(scope.commissionRateBps)}</dd></div>}
      </dl>
    </div>
  );
}
