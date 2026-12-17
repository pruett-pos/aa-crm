import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { getCatalogStore } from "@/lib/catalog/index.ts";
import { SEARCH_ROLES, canSeeInactive, clampLimit, parseQuery, searchFamilies, searchResultView } from "@/lib/catalog/search.ts";
import { getScopeStore } from "@/lib/scopes/index.ts";

// Role: admin and estimators (the people who build scopes and templates). Type-ahead product search.
// ?q= (2+ characters), ?limit= (default 25, at most 50), ?inactive=1 (admin only: include products Pruett no longer lists).
// ?families=1: product families (one product in any color) come first, marked kind "family" (scope builder, templates).
// Cost fields are only returned to roles that may see scope margin.
export async function GET(req: Request) {
  const check = await requireRole(...SEARCH_ROLES);
  if (!check.ok) return check.response;
  if (!allow(`product-search:${check.user.id}`, 600, 5 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const url = new URL(req.url);
  const terms = parseQuery(url.searchParams.get("q"));
  if (!terms) return Response.json({ products: [] });
  const includeInactive = url.searchParams.get("inactive") === "1" && canSeeInactive(check.user.role);
  const found = await getCatalogStore().search({ terms, includeInactive, take: clampLimit(url.searchParams.get("limit")) });
  const families = url.searchParams.get("families") === "1" ? searchFamilies(await getScopeStore().listFamilies(), terms, check.user.role) : [];
  return Response.json({ products: [...families, ...found.map((p) => searchResultView(p, check.user.role))] });
}
