import { requireRole } from "@/lib/auth/index.ts";
import { templateDeps } from "@/lib/estimating/index.ts";
import { templateErrorResponse } from "@/lib/estimating/http.ts";
import { promoteTemplate } from "@/lib/estimating/template-service.ts";

type Ctx = { params: Promise<{ id: string }> };

// Role: admin only. Makes someone's personal template a company template.
export async function POST(_req: Request, { params }: Ctx) {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  try {
    return Response.json({ template: await promoteTemplate(templateDeps(check.user), check.user, (await params).id) });
  } catch (e) {
    return templateErrorResponse(e);
  }
}
