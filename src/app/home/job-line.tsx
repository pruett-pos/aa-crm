import Link from "next/link";
import { StageBadge } from "@/app/stage-badge.tsx";
import { en } from "@/i18n/en.ts";
import type { NextStep } from "@/lib/jobs/next-step.ts";

/** "Next: Build packages", or who owns the step when this person cannot do it. */
export function nextLine(step: NextStep | null | undefined): string | null {
  if (!step) return null;
  return step.canAct ? en.home.nextLabel(step.label) : `${en.home.nextLabel(step.label)} · ${en.home.waitingOn(en.roles[step.ownedBy])}`;
}

/** One job in a list: the whole row is a single tap target that opens the job overview. */
export function JobLine(props: { href: string; title: string; subtitle?: string | null; note?: string | null; stage?: string | null; step?: NextStep | null; flagged?: boolean }) {
  const next = nextLine(props.step);
  return (
    <Link href={props.href} className={props.flagged ? "job-row home-item flagged" : "job-row home-item"}>
      <span className="home-item-main">
        <strong>{props.title}</strong>
        {props.stage && <StageBadge stage={props.stage} />}
      </span>
      {props.subtitle && <span className="muted home-item-sub">{props.subtitle}</span>}
      {props.note && <span className="home-item-note">{props.note}</span>}
      {next && <span className="home-item-next">{next}</span>}
    </Link>
  );
}

export const mapsUrl = (address: string) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;
export const telUrl = (phone: string) => `tel:${phone.replace(/[^\d+]/g, "")}`;
