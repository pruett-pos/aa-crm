import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { isDateString, localDate } from "@/lib/commission/periods.ts";
import { getLeadStore } from "@/lib/leads/index.ts";
import { SLOT_MINUTES, addWeeks, centralInstant, mondayOf } from "@/lib/leads/slots.ts";

// Roles: CSR and admin. The raw facts for one week of the booking grid: who the estimators are (with their market) and when
// they are already booked. The screen turns that into open slots with weekSlots(), the same code the server uses to refuse a double booking.
export async function GET(req: Request) {
  const check = await requireRole("csr", "admin");
  if (!check.ok) return check.response;
  if (!allow(`slots:${check.user.id}`, 300, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const now = new Date();
  const asked = new URL(req.url).searchParams.get("week") ?? "";
  if (asked && !isDateString(asked)) return Response.json({ error: "invalid_body" }, { status: 400 });
  const monday = mondayOf(asked || localDate(now));
  const from = new Date(centralInstant(monday, 0).getTime() - SLOT_MINUTES * 60_000);
  const to = new Date(centralInstant(addWeeks(monday, 1), 0).getTime() + SLOT_MINUTES * 60_000);
  const store = getLeadStore();
  const [estimators, booked] = await Promise.all([store.listEstimators(), store.appointmentsBetween(from, to)]);
  return Response.json({ week: monday, now: now.toISOString(), estimators, booked: booked.map((b) => ({ estimatorId: b.estimatorId, at: b.at.toISOString() })) });
}
