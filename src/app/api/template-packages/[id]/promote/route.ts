import { requireRole } from "@/lib/auth/index.ts";
import { packageDeps } from "@/lib/estimating/index.ts";
import { templateErrorResponse } from "@/lib/estimating/http.ts";
import { promotePackage } from "@/lib/estimating/package-service.ts";

type Ctx = { params: Promise<{ id: string }> };

// Role: admin only. Makes someone's personal package a company package (its templates must be company templates).
export async function POST(_req: Request, { params }: Ctx) {
  const check = await requireRole("admin");
  if (!check.ok) return check.response;
  try {
    return Response.json({ package: await promotePackage(packageDeps(check.user), check.user, (await params).id) });
  } catch (e) {
    return templateErrorResponse(e);
  }
}
