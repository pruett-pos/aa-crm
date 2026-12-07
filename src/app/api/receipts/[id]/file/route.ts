import { requireRole } from "@/lib/auth/index.ts";
import { getCostStore } from "@/lib/costs/index.ts";
import { canSeeReceiptFile } from "@/lib/costs/access.ts";

type Ctx = { params: Promise<{ id: string }> };

// The receipt's PDF or image. Roles: anyone who may review it, or see cost detail on a job it is applied to
// (admin, accounting, the job's PM). Estimators see totals only, so never the file.
export async function GET(_req: Request, { params }: Ctx) {
  const check = await requireRole("admin", "accounting", "production_manager");
  if (!check.ok) return check.response;
  const { id } = await params;
  const store = getCostStore();
  if (!(await canSeeReceiptFile(store, check.user, id))) return Response.json({ error: "not_found" }, { status: 404 });
  const file = await store.receiptFile(id);
  if (!file) return Response.json({ error: "not_found" }, { status: 404 });
  return new Response(Buffer.from(file.data), {
    headers: {
      "content-type": file.mime, "content-disposition": `inline; filename="${file.name.replace(/[^\w.\- ]/g, "_")}"`,
      "cache-control": "private, no-store", "x-content-type-options": "nosniff",
    },
  });
}
