import { z } from "zod";
import { requireRole } from "@/lib/auth/index.ts";
import { allow } from "@/lib/auth/rate-limit.ts";
import { packageDeps } from "@/lib/estimating/index.ts";
import { templateErrorResponse } from "@/lib/estimating/http.ts";
import { PackageBody, toPackageInput } from "@/lib/estimating/package-body.ts";
import { createPackage, listPackages } from "@/lib/estimating/package-service.ts";

// Roles: admin and estimators. GET lists the packages this person may see (company ones, their own, and for an admin
// everyone's personal ones). POST makes one: `company: true` only for an admin; otherwise a personal package.
// A package only points at existing templates: no quantities or money here.
export async function GET() {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  try {
    return Response.json({ packages: await listPackages(packageDeps(check.user).packages, check.user) });
  } catch (e) {
    return templateErrorResponse(e);
  }
}

export async function POST(req: Request) {
  const check = await requireRole("admin", "estimator");
  if (!check.ok) return check.response;
  if (!allow(`templates:${check.user.id}`, 120, 15 * 60 * 1000)) return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = PackageBody.extend({ company: z.boolean().default(false) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  const { company, ...body } = parsed.data;
  try {
    return Response.json({ package: await createPackage(packageDeps(check.user), check.user, toPackageInput(body), company) }, { status: 201 });
  } catch (e) {
    return templateErrorResponse(e);
  }
}
