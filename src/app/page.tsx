import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { navFor } from "@/lib/nav/items.ts";
import { en } from "@/i18n/en.ts";

export default async function HomePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  // The menu is the source of truth for what this role can open; home just puts the main ones in big, easy targets.
  const nav = navFor(user.role);
  const start = nav.tabs.filter((i) => i.key !== "home");

  return (
    <>
      <h1>{en.home.greeting(user.fullName)}</h1>
      <p>
        {en.home.roleLabel}: <span className="badge">{en.roles[user.role]}</span>
      </p>
      <p className="muted">{en.home.welcomeBack} {en.home.jobsHint}</p>
      {start.length > 0 && (
        <div className="home-grid">
          {start.map((i) => (
            <Link key={i.key} href={i.href} className="home-card">{i.label}</Link>
          ))}
        </div>
      )}
    </>
  );
}
