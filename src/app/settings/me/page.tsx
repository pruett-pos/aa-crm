import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/index.ts";
import { prismaRoofusStore } from "@/lib/roofus/index.ts";
import { en } from "@/i18n/en.ts";
import { VoiceForm } from "./voice-form.tsx";

export const dynamic = "force-dynamic";

// Every signed-in person: their own settings (for now, the Roofus voice).
export default async function MySettingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const row = await prismaRoofusStore().get(user.id);
  const r = en.roofus;
  return (
    <>
      <p><Link href="/">{en.home.back}</Link></p>
      <h1>{r.settingsTitle}</h1>
      <h2>{r.voiceHeading}</h2>
      <p className="muted">{r.voiceHelp}</p>
      <VoiceForm initial={row?.voice ?? true} label={r.voiceOn} saved={r.saved} failed={r.saveFailed} />
    </>
  );
}
