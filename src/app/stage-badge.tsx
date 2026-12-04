import { stageDisplay } from "@/lib/jobs/stage-display.ts";

/** A job stage as a colored pill in plain English. */
export function StageBadge({ stage }: { stage: string }) {
  const d = stageDisplay(stage);
  return <span className={`stage stage-${d.group}`}>{d.label}</span>;
}
