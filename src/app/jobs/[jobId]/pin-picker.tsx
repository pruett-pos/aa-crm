"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { en } from "@/i18n/en.ts";
import { MAP_PX, MAX_ZOOM, MIN_ZOOM, START_ZOOM, latLngToPixel, panCenter, pixelToLatLng, type LatLng } from "@/lib/aerial/pin-geometry.ts";

const STEP = MAP_PX / 4;

/** "Place pin on the roof": a satellite map (a picture served by our own route) where the person taps the house. */
export function PinPicker({ jobId }: { jobId: string }) {
  const t = en.aerial.pin;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "nostart">("idle");
  const [center, setCenter] = useState<LatLng | null>(null);
  const [zoom, setZoom] = useState(START_ZOOM);
  const [pin, setPin] = useState<LatLng | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [mapBroken, setMapBroken] = useState(false);
  const img = useRef<HTMLImageElement>(null);

  async function openPicker() {
    setOpen(true); setMsg(null); setPin(null); setMapBroken(false); setState("loading");
    const res = await fetch(`/api/jobs/${jobId}/pin-start`).catch(() => null);
    const out = (await res?.json().catch(() => null)) as { lat?: number; lng?: number; zoom?: number; source?: string } | null;
    if (!res?.ok || out?.lat === undefined || out.lng === undefined) return setState("nostart");
    const c = { lat: out.lat, lng: out.lng };
    setCenter(c); setZoom(out.zoom ?? START_ZOOM);
    if (out.source === "pin") setPin(c);
    setState("ready");
  }

  function tap(e: React.MouseEvent<HTMLImageElement>) {
    if (!center || !img.current) return;
    const r = img.current.getBoundingClientRect();
    setPin(pixelToLatLng(center, zoom, ((e.clientX - r.left) / r.width) * MAP_PX, ((e.clientY - r.top) / r.height) * MAP_PX));
  }
  const pan = (dx: number, dy: number) => center && setCenter(panCenter(center, zoom, dx, dy));

  async function save() {
    if (!pin) return;
    setBusy(true); setMsg(null);
    const res = await fetch(`/api/jobs/${jobId}/aerial/pin`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(pin) }).catch(() => null);
    const out = (await res?.json().catch(() => null)) as { result?: { status: string } } | null;
    setBusy(false);
    if (!res?.ok || !out?.result) return setMsg({ ok: false, text: t.saveFailed });
    const status = out.result.status;
    setMsg({ ok: status === "ok", text: t.result[status] ?? t.saveFailed });
    router.refresh();
    if (status === "ok") setOpen(false);
  }

  if (!open) {
    return (
      <p>
        <button type="button" className="secondary" onClick={openPicker}>{t.button}</button>
        {msg && <span className={msg.ok ? "ok" : "error"} role="status"> {msg.text}</span>}
      </p>
    );
  }

  const marker = center && pin ? latLngToPixel(center, zoom, pin) : null;
  return (
    <div className="pin-picker" role="group" aria-label={t.title}>
      <h3>{t.title}</h3>
      <p className="muted small-text">{t.help}</p>
      {state === "loading" && <p className="muted">{t.loading}</p>}
      {state === "nostart" && <p className="error">{t.noStart}</p>}
      {state === "ready" && center && (
        <>
          <div className="pin-map">
            {mapBroken
              ? <p className="error">{t.mapError}</p>
              : <img ref={img} src={`/api/jobs/${jobId}/pin-map?lat=${center.lat.toFixed(6)}&lng=${center.lng.toFixed(6)}&zoom=${zoom}`} alt={t.mapAlt} width={MAP_PX} height={MAP_PX} onClick={tap} onError={() => setMapBroken(true)} draggable={false} />}
            {marker && marker.x >= 0 && marker.x <= MAP_PX && marker.y >= 0 && marker.y <= MAP_PX && (
              <span className="pin-marker" aria-label={t.marker} style={{ left: `${(marker.x / MAP_PX) * 100}%`, top: `${(marker.y / MAP_PX) * 100}%` }} />
            )}
          </div>
          <div className="pin-controls">
            <button type="button" className="secondary" aria-label={t.north} onClick={() => pan(0, -STEP)}>↑</button>
            <button type="button" className="secondary" aria-label={t.south} onClick={() => pan(0, STEP)}>↓</button>
            <button type="button" className="secondary" aria-label={t.west} onClick={() => pan(-STEP, 0)}>←</button>
            <button type="button" className="secondary" aria-label={t.east} onClick={() => pan(STEP, 0)}>→</button>
            <button type="button" className="secondary" aria-label={t.zoomIn} disabled={zoom >= MAX_ZOOM} onClick={() => { setZoom(zoom + 1); setMapBroken(false); }}>+</button>
            <button type="button" className="secondary" aria-label={t.zoomOut} disabled={zoom <= MIN_ZOOM} onClick={() => { setZoom(zoom - 1); setMapBroken(false); }}>−</button>
            <button type="button" className="secondary" onClick={() => setPin(center)}>{t.useCenter}</button>
          </div>
          {!pin && <p className="muted small-text">{t.noPinYet}</p>}
        </>
      )}
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
      <p>
        <button type="button" disabled={!pin || busy || state !== "ready"} onClick={save}>{busy ? t.saving : t.save}</button>{" "}
        <button type="button" className="secondary" disabled={busy} onClick={() => setOpen(false)}>{t.cancel}</button>
      </p>
    </div>
  );
}
