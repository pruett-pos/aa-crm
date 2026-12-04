import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { getLeadStore } from "@/lib/leads/index.ts";
import { searchCustomers } from "@/lib/leads/logic.ts";
import { shouldLookup } from "@/lib/leads/lookup.ts";
import { leadErrorResponse } from "@/lib/leads/http.ts";

// Roles: CSR and admin. As a CSR types a phone number (7+ digits) the screen shows who it is and who the call routes to.
// Returns the matching customers, the Production Manager rows and the names the banner needs; the screen works out the route
// with the same function that saves the lead.
export async function GET(req: Request) {
  const check = await requireRole("csr", "admin");
  if (!check.ok) return check.response;
  if (!allow(`lookup:${check.user.id}`, 300, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const phone = new URL(req.url).searchParams.get("phone") ?? "";
  if (!shouldLookup(phone)) return Response.json({ customers: [], pms: [], names: {} });
  try {
    const store = getLeadStore();
    const [customers, pms] = await Promise.all([searchCustomers(store, phone), store.getPmRows()]);
    const ids = [...new Set([...customers.map((c) => c.lastEstimatorId), ...pms.map((p) => p.userId)].filter((x): x is string => !!x))];
    return Response.json({ customers, pms, names: await store.userNames(ids) });
  } catch (e) {
    return leadErrorResponse(e);
  }
}
