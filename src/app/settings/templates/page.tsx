import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { getPackageStore, getTemplateStore } from "@/lib/estimating/index.ts";
import { listPackages } from "@/lib/estimating/package-service.ts";
import { listTemplates } from "@/lib/estimating/template-service.ts";
import { getScopeStore } from "@/lib/scopes/index.ts";
import { en } from "@/i18n/en.ts";
import { TemplatesClient } from "./templates-client.tsx";
import { PackagesClient } from "./packages-client.tsx";

// Admins and estimators. Templates, then the packages made from them. Admins manage company templates and see everyone's personal ones (to promote them); an estimator
// sees the company templates read-only and manages their own. Reached from Settings (admins) and from the scope page.
export default async function TemplatesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "admin" && user.role !== "estimator") redirect("/");

  const templates = await listTemplates(getTemplateStore(), user);
  const packages = await listPackages(getPackageStore(), user);
  const used = new Set(templates.flatMap((t) => t.lines.map((l) => l.productId).filter(Boolean)));
  const usedFamilies = new Set(templates.flatMap((t) => t.lines.map((l) => l.familyId).filter(Boolean)));
  const products = [
    ...(await getScopeStore().listProducts()).filter((p) => used.has(p.id)).map((p) => ({ id: p.id, name: p.name, unit: p.unit, active: p.active !== false })),
    // Families (any color) a template uses: same shape, so the editor can show their names.
    ...(await getScopeStore().listFamilies()).filter((f) => usedFamilies.has(f.id)).map((f) => ({ id: f.id, name: f.name, unit: f.unit, active: f.usable })),
  ];
  return (
    <>
      <p><Link href={user.role === "admin" ? "/settings" : "/"}>{en.templates.back}</Link></p>
      <h1>{en.templates.title}</h1>
      <p className="muted">{en.templates.help}</p>
      <TemplatesClient initial={JSON.parse(JSON.stringify(templates))} products={products} me={{ id: user.id, role: user.role }} />
      <PackagesClient
        initial={JSON.parse(JSON.stringify(packages))}
        templates={templates.map((x) => ({ id: x.id, name: x.name, division: x.division, ownerId: x.ownerId, tiered: x.tiered }))}
        me={{ id: user.id, role: user.role }}
      />
    </>
  );
}
