// Receipts waiting in the review queue, as reminders inside the CRM only (no email). Who sees which receipt:
//   - admin and accounting: every receipt;
//   - a Production Manager: receipts whose suggested trade is one they manage, plus every receipt whose trade is not
//     known yet (all PMs see those);
//   - everyone else: none.
// After OVERDUE_AFTER_DAYS a receipt turns amber and also shows on the admin's home screen. Pure: rows come from
// CostStore.receiptsToReview().
import type { Role } from "../auth/roles.ts";
import { daysOpen } from "../production/material-reminders.ts";
import type { Division } from "../rules.ts";
import { canReviewReceipt } from "./rights.ts";
import type { ReceiptRow, ReviewSummary } from "./types.ts";

export const OVERDUE_AFTER_DAYS = 3;
export const REVIEW_ROLES = ["admin", "accounting", "production_manager"] as const satisfies readonly Role[];
export const canSeeReviewQueue = (role: Role) => (REVIEW_ROLES as readonly string[]).includes(role);

export type ReceiptReminder = {
  id: string; supplierName: string; invoiceNumber: string; totalCents: number; suggestedDivision: Division | null;
  createdAt: Date; daysWaiting: number; overdue: boolean; href: string;
};

export const receiptHref = (id: string) => `/receipts#receipt-${id}`;

/** The receipts this person may review, oldest first. */
export function visibleReceipts<R extends Pick<ReceiptRow, "suggestedDivision" | "createdAt">>(
  rows: readonly R[], user: { role: Role }, pmDivisions: readonly Division[],
): R[] {
  return rows.filter((r) => canReviewReceipt(user, r.suggestedDivision, pmDivisions)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

export function toReminder(r: ReviewSummary, now: Date): ReceiptReminder {
  const d = daysOpen(r.createdAt, now);
  return {
    id: r.id, supplierName: r.supplierName, invoiceNumber: r.invoiceNumber, totalCents: r.totalCents, suggestedDivision: r.suggestedDivision,
    createdAt: r.createdAt, daysWaiting: d, overdue: d >= OVERDUE_AFTER_DAYS, href: receiptHref(r.id),
  };
}

/**
 * What the home screen shows. PM: every receipt they may review ("Receipts to review"). Admin: only the overdue ones
 * ("Receipts waiting over 3 days"). Accounting sees them in the office work queues instead. Everyone else: nothing.
 */
export function homeReceipts(rows: readonly ReviewSummary[], user: { role: Role }, pmDivisions: readonly Division[], now: Date): ReceiptReminder[] {
  if (user.role === "production_manager") return visibleReceipts(rows, user, pmDivisions).map((r) => toReminder(r, now));
  if (user.role === "admin") return visibleReceipts(rows, user, pmDivisions).map((r) => toReminder(r, now)).filter((r) => r.overdue);
  return [];
}

/** The number on the Receipts nav item: receipts this person may review. Crew, CSR and estimators: 0. */
export function receiptBadgeCount(rows: readonly ReviewSummary[], user: { role: Role }, pmDivisions: readonly Division[]): number {
  return visibleReceipts(rows, user, pmDivisions).length;
}
