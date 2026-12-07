// The crew leader's job card: everything a crew needs on site, nothing they must not see.
// Built only from data the crew-safe views already filter (productionView, workOrdersView), plus the estimator's name and phone.
// There is deliberately no price, cost, margin, commission, customer phone or customer email anywhere in this type.
import type { Division } from "../rules.ts";
import { STAGES } from "../rules.ts";
import type { Actor } from "../production/types.ts";
import { productionView, type ProductionView } from "../production/logic.ts";
import type { ProductionStore } from "../production/types.ts";
import { workOrdersView, WorkOrderError, type WorkOrdersOverview } from "../workorders/logic.ts";
import type { WorkOrderStore } from "../workorders/types.ts";

export type CrewCardTrade = {
  division: Division;
  status: string;
  installDate: string | null;
  /** The chosen package's title: the scope summary. */
  packageTitle: string | null;
  materials: { description: string; sku: string | null; unit: string; quantity: number; color: string | null; specialOrder: boolean; needsPick: boolean }[];
  /** The issued work order for this trade, once there is one. */
  workOrder: { notes: string | null; tasks: { description: string; quantity: number; unit: string; note: string | null }[] } | null;
};

export type CrewCard = {
  job: { id: string; jobNumber: number; stage: string; address: string; customerName: string | null };
  estimator: { name: string; phone: string | null } | null;
  trades: CrewCardTrade[];
  /** True once every trade is complete: the closeout punchlist applies. */
  inCloseout: boolean;
};

export function buildCrewCard(a: {
  production: ProductionView; workOrders: WorkOrdersOverview | null; estimator: { name: string; phone: string | null } | null;
}): CrewCard {
  const { production: p } = a;
  return {
    job: { id: p.job.id, jobNumber: p.job.jobNumber, stage: p.job.stage, address: p.job.propertyAddress, customerName: p.job.customerName },
    estimator: a.estimator ? { name: a.estimator.name, phone: a.estimator.phone } : null,
    trades: p.trades.map((t) => {
      const section = p.materials?.sections.find((s) => s.division === t.division) ?? null;
      const order = a.workOrders?.orders.find((o) => o.division === t.division && o.status === "issued") ?? null;
      return {
        division: t.division, status: t.status, installDate: t.installDate,
        packageTitle: section?.packageTitle ?? null,
        materials: (section?.lines ?? []).map((l) => ({ description: l.description, sku: l.sku, unit: l.unit, quantity: l.quantity, color: l.color, specialOrder: l.specialOrder, needsPick: l.needsPick })),
        workOrder: order ? { notes: order.notes, tasks: order.lines.map((l) => ({ description: l.description, quantity: l.quantity, unit: l.unit, note: l.note })) } : null,
      };
    }),
    inCloseout: STAGES.indexOf(p.job.stage as (typeof STAGES)[number]) >= STAGES.indexOf("closeout_punchlist"),
  };
}

/** Loads the card for this person. Throws ProductionError("not_found" | "forbidden") like productionView. */
export async function loadCrewCard(prod: ProductionStore, wo: WorkOrderStore, actor: Actor, jobId: string): Promise<CrewCard> {
  const production = await productionView(prod, actor, jobId);
  const [estimator, workOrders] = await Promise.all([
    prod.estimatorContact(jobId),
    workOrdersView(wo, actor, jobId).catch((e) => { if (e instanceof WorkOrderError) return null; throw e; }),
  ]);
  return buildCrewCard({ production, workOrders, estimator });
}
