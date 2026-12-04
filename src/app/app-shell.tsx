import type { ReactNode } from "react";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { navFor } from "@/lib/nav/items.ts";
import { en } from "@/i18n/en.ts";
import { crewStrings } from "@/i18n/crew.ts";
import { LangToggle } from "./lang-toggle.tsx";
import { SidebarLinks, TabBar } from "./nav-links.tsx";
import { SearchBox } from "./search-box.tsx";
import { SignOutButton } from "./sign-out-button.tsx";

/** Persistent navigation around every signed-in page: a left sidebar on desktop, a bottom tab bar under 900px. */
export async function AppShell({ children }: { children: ReactNode }) {
  const user = await getCurrentUser();
  if (!user) return <main>{children}</main>; // sign-in pages stay bare

  const nav = navFor(user.role);
  const lang = user.preferredLang === "ru" ? "ru" : "en";
  const crewT = crewStrings(lang);
  const toggle = user.role === "crew_leader" ? <LangToggle current={lang} label={crewT.lang.label} names={{ en: crewT.lang.en, ru: crewT.lang.ru }} /> : null;
  const everything = [...nav.tabs, ...nav.more];
  return (
    <div className="shell">
      <aside className="sidebar noprint">
        <div className="brand">{en.appName}</div>
        <SearchBox variant="sidebar" />
        <SidebarLinks items={everything} />
        <div className="sidebar-foot">
          <p className="small-text">{en.nav.signedInAs} {user.fullName}<br /><span className="badge">{en.roles[user.role]}</span></p>
          <SignOutButton />
        </div>
      </aside>
      <div className="shell-body">
        <SearchBox variant="top" />
        {toggle}
        <main>{children}</main>
      </div>
      <TabBar tabs={nav.tabs} more={nav.more}>
        <div className="sheet-foot"><p className="small-text">{en.nav.signedInAs} {user.fullName} · {en.roles[user.role]}</p><SignOutButton /></div>
      </TabBar>
    </div>
  );
}
