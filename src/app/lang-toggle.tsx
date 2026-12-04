"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** English / Russian switch for crew screens. Saves to the user's profile, then reloads the page in that language. */
export function LangToggle({ current, label, names }: { current: "en" | "ru"; label: string; names: { en: string; ru: string } }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function pick(lang: "en" | "ru") {
    if (lang === current || busy) return;
    setBusy(true);
    await fetch("/api/me/language", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lang }) }).catch(() => null);
    setBusy(false);
    router.refresh();
  }
  return (
    <div className="lang-toggle noprint" role="group" aria-label={label}>
      {(["en", "ru"] as const).map((l) => (
        <button key={l} type="button" aria-pressed={l === current} className={l === current ? "on" : "secondary"} disabled={busy} onClick={() => pick(l)}>{names[l]}</button>
      ))}
    </div>
  );
}
