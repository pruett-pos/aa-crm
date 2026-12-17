"use client";

import { useEffect, useRef, useState } from "react";
import { pickVoice } from "@/lib/roofus/voice.ts";

type Props = {
  lang?: string; title: string; dateLabel: string; quote: string; byline: string; speech: string; voice: boolean; note?: string | null;
  t: { imageAlt: string; play: string; stop: string; close: string; cardLabel: string };
};

/** Daily welcome from Roofus. Closing it tells the server, which remembers it for the rest of the company-time day. */
export function RoofusCard({ lang, title, dateLabel, quote, byline, speech, voice, note, t }: Props) {
  const [open, setOpen] = useState(true);
  const [speaking, setSpeaking] = useState(false);
  const [canSpeak, setCanSpeak] = useState(false);
  const spoke = useRef(false);

  /** Voices load late in some browsers: use them if there, else wait briefly for "voiceschanged", else speak in the default voice. */
  function speak() {
    const synth = window.speechSynthesis;
    synth.cancel();
    const say = () => {
      const { lang: l, voice: v } = pickVoice(synth.getVoices(), lang);
      const u = new SpeechSynthesisUtterance(speech);
      u.lang = l;
      if (v) u.voice = v;
      u.onstart = () => setSpeaking(true);
      u.onend = () => setSpeaking(false);
      u.onerror = () => setSpeaking(false); // a browser that blocks auto-play lands here; Play stays available
      synth.speak(u);
    };
    if (synth.getVoices().length > 0) return say();
    let done = false;
    const go = () => { if (done) return; done = true; synth.removeEventListener("voiceschanged", go); window.clearTimeout(timer); say(); };
    const timer = window.setTimeout(go, 1500);
    synth.addEventListener("voiceschanged", go);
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
        {note && <p className="roofus-note">{note}</p>}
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
