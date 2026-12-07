import { requireRole } from "@/lib/auth/index.ts";
import { getFamilyStore } from "@/lib/catalog/index.ts";
import { suggestFamilies } from "@/lib/catalog/families.ts";

// Role: admin only. Suggested families: active products not in a family whose names differ only by a color word.
// Nothing is changed; the admin creates the families they want.
export async function GET() {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  return Response.json({ suggestions: suggestFamilies(await getFamilyStore().products()) });
}
