"use client";

import { useEffect, useRef, useState } from "react";

type Props = {
  title: string; dateLabel: string; quote: string; byline: string; speech: string; voice: boolean;
  t: { imageAlt: string; play: string; stop: string; close: string; cardLabel: string };
};

/** Daily welcome from Roofus. Closing it tells the server, which remembers it for the rest of the company-time day. */
export function RoofusCard({ title, dateLabel, quote, byline, speech, voice, t }: Props) {
  const [open, setOpen] = useState(true);
  const [speaking, setSpeaking] = useState(false);
  const [canSpeak, setCanSpeak] = useState(false);
  const spoke = useRef(false);

  function speak() {
    const synth = window.speechSynthesis;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(speech);
    u.lang = "en-US";
    const v = synth.getVoices().find((x) => x.lang === "en-US" || x.lang.startsWith("en-US"));
    if (v) u.voice = v;
    u.onstart = () => setSpeaking(true);
    u.onend = () => setSpeaking(false);
    u.onerror = () => setSpeaking(false); // a browser that blocks auto-play lands here; Play stays available
    synth.speak(u);
  }
  function stop() {
    window.speechSynthesis.cancel();
    setSpeaking(false);
  }

  useEffect(() => {
    const ok = typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
    setCanSpeak(ok);
    if (ok && voice && !spoke.current) { spoke.current = true; speak(); } // browsers that need a tap first simply stay silent
    return () => { if (ok) window.speechSynthesis.cancel(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function close() {
    if (canSpeak) window.speechSynthesis.cancel();
    setOpen(false);
    void fetch("/api/me/roofus-greeting", { method: "POST" }).catch(() => null);
  }

  if (!open) return null;
  return (
    <section className="roofus-card noprint" aria-label={t.cardLabel}>
      <img className="roofus-img" src="/roofus.png" alt={t.imageAlt} width={96} height={96} />
      <div className="roofus-body">
        <h2>{title}</h2>
        <p className="roofus-date">{dateLabel}</p>
        <blockquote className="roofus-quote">{quote}<footer>{byline}</footer></blockquote>
        <div className="roofus-actions">
          {canSpeak && (
            <button type="button" className="secondary" onClick={speaking ? stop : speak}>{speaking ? t.stop : t.play}</button>
          )}
          <button type="button" onClick={close}>{t.close}</button>
        </div>
      </div>
    </section>
  );
}
