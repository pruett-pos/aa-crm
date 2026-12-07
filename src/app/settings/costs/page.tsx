import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { getCostStore } from "@/lib/costs/index.ts";
import { en } from "@/i18n/en.ts";
import { CostAccountsForm } from "./accounts-form.tsx";

// Admin only.
export default async function CostSettingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "admin") redirect("/");
  const accounts = await getCostStore().costAccounts();
  return (
    <>
      <p><Link href="/settings">{en.settingsIndex.title}</Link></p>
      <h1>{en.costs.settings.title}</h1>
      <p className="muted">{en.costs.settings.help}</p>
      <p className="muted">{en.costs.settings.notConnected}</p>
      <CostAccountsForm initial={accounts} />
    </>
  );
}
