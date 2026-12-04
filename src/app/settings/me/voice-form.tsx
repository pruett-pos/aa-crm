"use client";

import { useState } from "react";

export function VoiceForm({ initial, label, saved, failed }: { initial: boolean; label: string; saved: string; failed: string }) {
  const [on, setOn] = useState(initial);
  const [msg, setMsg] = useState("");
  async function change(next: boolean) {
    setOn(next);
    setMsg("");
    const res = await fetch("/api/me/roofus-voice", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on: next }) }).catch(() => null);
    if (res?.ok) setMsg(saved);
    else { setOn(!next); setMsg(failed); }
  }
  return (
    <div>
      <label className="field-work voice-row">
        <input type="checkbox" checked={on} onChange={(e) => change(e.target.checked)} />
        <span>{label}</span>
      </label>
      <p className="muted small-text" role="status">{msg}</p>
    </div>
  );
}
