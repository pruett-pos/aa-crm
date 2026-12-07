import { z } from "zod";
import { MEASURE_KEYS } from "./templates.ts";
import type { Division } from "../rules.ts";
import type { TemplateInput } from "./template-service.ts";

// The shape a template arrives in. The service does the real checks (validateTemplate); this only bounds sizes and types.
const Auto = z.object({
  measureKey: z.enum(MEASURE_KEYS), factor: z.number().finite(), factorOp: z.enum(["per", "covers"]),
  wasteBps: z.number().int(), rounding: z.enum(["up", "two_decimals"]),
});
const Line = z.object({
  tier: z.enum(["good", "better", "best"]).nullable().default(null),
  enabled: z.boolean().default(true),
  kind: z.enum(["material", "labor", "misc"]),
  productId: z.string().max(64).nullable().default(null),
  familyId: z.string().max(64).nullable().default(null),
  description: z.string().max(400).nullable().default(null),
  unit: z.string().max(20).nullable().default(null),
  unitCostCents: z.number().int().nullable().default(null),
  qtyMode: z.enum(["measure", "fixed", "site"]),
  auto: Auto.nullable().default(null),
  fixedQty: z.number().finite().nullable().default(null),
});
export const TemplateBody = z.object({
  name: z.string().max(200),
  division: z.string().max(30),
  tiered: z.boolean().default(false),
  notes: z.string().max(4000).nullable().default(null),
  ballparkDefault: z.boolean().default(false),
  lines: z.array(Line).max(200),
});

export const toInput = (b: z.infer<typeof TemplateBody>): TemplateInput => ({ ...b, division: b.division as Division, lines: b.lines.map((l) => ({ ...l, sortOrder: 0 })) });
