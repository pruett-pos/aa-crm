import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { loadHomeFor } from "@/lib/home/index.ts";
import { canSeeQueues } from "@/lib/queues/selection.ts";
import { NeedsAttention } from "./home/needs-attention.tsx";
import { EstimatorDay } from "./home/estimator-day.tsx";
import { CsrHome } from "./home/csr-home.tsx";
import { CrewToday } from "./home/crew-today.tsx";
import { RoofusCard } from "./home/roofus-card.tsx";
import { loadGreeting, prismaRoofusStore } from "@/lib/roofus/index.ts";
import { en } from "@/i18n/en.ts";

// Each role lands on what needs them today. What each role may see is decided in src/lib/home (role-scoped queries).
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const view = await loadHomeFor(user);
  const materialLists = view.kind === "estimator" ? view.materialLists.length : 0;   // Roofus mentions open material lists (estimators)
  const greeting = await loadGreeting(prismaRoofusStore(), { id: user.id, fullName: user.fullName, lang: user.role === "crew_leader" ? user.preferredLang : "en" }, new Date(), { materialLists }).catch(() => null); // a greeting problem never breaks home
  const { imageAlt, play, stop, close, cardLabel } = en.roofus;
  const card = greeting?.show ? (
    <RoofusCard lang={user.role === "crew_leader" ? user.preferredLang : "en"} title={greeting.title} dateLabel={greeting.dateLabel} quote={greeting.quote.text} byline={greeting.byline} speech={greeting.speech} voice={greeting.voice} note={greeting.note}
      t={{ imageAlt, play, stop, close, cardLabel }} />
  ) : null;
  const body = (() => {
    switch (view.kind) {
      case "attention": return <NeedsAttention groups={view.groups} showQueues={canSeeQueues(user.role)} />;
      case "estimator": return <EstimatorDay view={view} />;
      case "csr": return <CsrHome view={view} />;
      case "crew": return <CrewToday view={view} lang={user.preferredLang} />;
    }
  })();
  return <>{card}{body}</>;
}
