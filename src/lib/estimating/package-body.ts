import { z } from "zod";
import type { PackageInput } from "./package-service.ts";

// The shape a package arrives in: a template picked for each trade. The service does the real checks (validatePackage).
export const PackageBody = z.object({
  name: z.string().max(200),
  notes: z.string().max(4000).nullable().default(null),
  items: z.array(z.object({ division: z.string().max(30), templateId: z.string().max(64) })).max(20),
});

/** The template ids, plus the trade each was picked for (so a template filed under the wrong trade is refused). */
export function toPackageInput(b: z.infer<typeof PackageBody>): PackageInput & { divisionOf: Record<string, string> } {
  return { name: b.name, notes: b.notes, templateIds: b.items.map((i) => i.templateId), divisionOf: Object.fromEntries(b.items.map((i) => [i.templateId, i.division])) };
}

export const FromPackageBody = z.object({
  packageId: z.string().max(64),
  tier: z.enum(["good", "better", "best"]),
  choices: z.record(z.string().max(30), z.enum(["replace", "skip"])).default({}),
  addDivisions: z.array(z.string().max(30)).max(20).default([]),
});
