import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { loadHomeFor } from "@/lib/home/index.ts";
import { canSeeQueues } from "@/lib/queues/selection.ts";
import { NeedsAttention } from "./home/needs-attention.tsx";
import { EstimatorDay } from "./home/estimator-day.tsx";
import { CsrHome } from "./home/csr-home.tsx";
import { CrewToday } from "./home/crew-today.tsx";

// Each role lands on what needs them today. What each role may see is decided in src/lib/home (role-scoped queries).
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const view = await loadHomeFor(user);
  switch (view.kind) {
    case "attention": return <NeedsAttention groups={view.groups} showQueues={canSeeQueues(user.role)} />;
    case "estimator": return <EstimatorDay view={view} />;
    case "csr": return <CsrHome view={view} />;
    case "crew": return <CrewToday view={view} lang={user.preferredLang} />;
  }
}
