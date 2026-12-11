import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { xactimateDeps } from "@/lib/xactimate/index.ts";
import { en } from "@/i18n/en.ts";
import { MappingsClient } from "./mappings-client.tsx";

// Admin only: the remembered Xactimate line -> A&A cost mappings.
export default async function XactimateMappingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "admin") redirect("/");
  const d = xactimateDeps();
  const [mappings, products, laborRates] = await Promise.all([d.store.listMappings(), d.store.listProducts(), d.store.laborRates()]);
  const used = new Set(mappings.flatMap((m) => m.items.flatMap((i) => (i.kind === "material" ? [i.productId] : []))));
  return (
    <>
      <p><Link href="/settings">{en.nav.settings}</Link></p>
      <h1>{en.xactimate.settingsTitle}</h1>
      <p className="muted">{en.xactimate.settingsHelp}</p>
      <MappingsClient
        initial={mappings.map((m) => ({ ...m, updatedAt: m.updatedAt.toISOString() }))}
        products={products.filter((p) => used.has(p.id)).map((p) => ({ id: p.id, name: p.name, unit: p.unit }))}
        laborRates={laborRates} />
    </>
  );
}
