import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { settingsFor } from "@/lib/settings/sections.ts";
import { en } from "@/i18n/en.ts";

export const dynamic = "force-dynamic";

// Admin: a card for every settings page. Everyone else only has "My settings".
export default async function SettingsIndexPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "admin") redirect("/settings/me");
  return (
    <>
      <h1>{en.settingsIndex.title}</h1>
      <p className="muted">{en.settingsIndex.help}</p>
      <div className="settings-cards">
        {settingsFor(user.role).map((s) => (
          <Link key={s.key} href={s.href} className="settings-card">
            <strong>{s.title}</strong>
            <span className="muted">{s.description}</span>
          </Link>
        ))}
      </div>
    </>
  );
}
