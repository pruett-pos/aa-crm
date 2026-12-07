// Request shapes for the cost routes. Money is sent in integer cents (the forms convert dollars).
import { z } from "zod";
import type { Division } from "../rules.ts";
import { DIVISIONS } from "../leads/types.ts";
import { COST_KINDS, SUPPLIERS } from "./types.ts";

const cents = z.number().int().min(-100_000_000).max(100_000_000);
const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().transform((s) => (s ? s : null));

export const FieldsSchema = z.object({
  supplier: z.enum(SUPPLIERS),
  supplierName: text(120).min(1),
  invoiceNumber: text(60).min(1),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  poNumber: optText(60),
  jobReference: optText(120),
  shipTo: optText(200),
  customerName: optText(120),
  subtotalCents: cents,
  taxCents: cents,
  totalCents: cents,
  kindHint: z.enum(COST_KINDS).nullable(),
});

export const PartSchema = z.object({ jobId: z.string().uuid(), division: z.enum(DIVISIONS as [Division, ...Division[]]), kind: z.enum(COST_KINDS), totalCents: cents });

export const ManualCostSchema = z.object({ fields: FieldsSchema, division: z.enum(DIVISIONS as [Division, ...Division[]]), kind: z.enum(COST_KINDS) });

export const ReceiptActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("apply"), fields: FieldsSchema.optional(), parts: z.array(PartSchema).min(1).max(10) }),
  z.object({ action: z.literal("not_a_job_cost"), note: optText(400).optional() }),
  z.object({ action: z.literal("void"), note: optText(400).optional() }),
  z.object({ action: z.literal("reallocate"), parts: z.array(PartSchema).min(1).max(10) }),
  z.object({ action: z.literal("void_applied"), reason: text(400).min(1) }),
]);
