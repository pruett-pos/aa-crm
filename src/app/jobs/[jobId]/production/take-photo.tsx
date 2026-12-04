"use client";

import { useRef, useState } from "react";
import { en } from "@/i18n/en.ts";

const MAX_SIDE = 2048;
/** The words the button and form use, so crew screens can pass them in Russian. */
export type PhotoStrings = {
  takePhoto: string; caption: string; captionPlaceholder: string; upload: string; uploading: string; discard: string;
  uploaded: string; uploadedNoCaption: string; uploadErrors: Record<string, string>;
};
const ENGLISH: PhotoStrings = en.photos;

/** Shrink a camera picture before it is sent: phone photos are often 10 MB or more. Falls back to the original file. */
async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")?.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
    return blob ?? file;
  } catch {
    return file;
  }
}

/** "Take photo": opens the tablet's camera, asks for an optional caption, sends the picture to CompanyCam. */
export function TakePhoto({ jobId, onDone, t = ENGLISH, defaultCaption = "", label }: {
  jobId: string; onDone?: () => void; t?: PhotoStrings;
  /** Pre-filled caption, e.g. the punchlist item being photographed. */
  defaultCaption?: string;
  /** Button text when it differs from t.takePhoto (e.g. "Add photo" on a punchlist item). */
  label?: string;
}) {
  const errText = (code?: string) => t.uploadErrors[code ?? ""] ?? t.uploadErrors.generic;
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [caption, setCaption] = useState(defaultCaption);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  function pick(f: File | undefined) {
    if (!f) return;
    if (preview) URL.revokeObjectURL(preview);
    setFile(f);
    setPreview(URL.createObjectURL(f));
    setMsg(null);
  }
  function reset() {
    if (preview) URL.revokeObjectURL(preview);
    setFile(null); setPreview(null); setCaption(defaultCaption);
    if (input.current) input.current.value = "";
  }

  async function send() {
    if (!file) return;
    setBusy(true);
    setMsg(null);
    const body = new FormData();
    body.set("photo", new File([await shrink(file)], "photo.jpg", { type: "image/jpeg" }));
    body.set("caption", caption);
    const res = await fetch(`/api/jobs/${jobId}/photos/upload`, { method: "POST", body }).catch(() => null);
    const out = (await res?.json().catch(() => ({}))) as { error?: string; captionSaved?: boolean } | undefined;
    setBusy(false);
    if (res?.ok) {
      setMsg({ ok: true, text: out?.captionSaved === false ? t.uploadedNoCaption : t.uploaded });
      reset();
      onDone?.();
    } else setMsg({ ok: false, text: errText(res?.status === 429 && !out?.error ? "rate_limited" : out?.error) });
  }

  return (
    <div className="take-photo field-work noprint">
      <input ref={input} type="file" accept="image/*" capture="environment" hidden onChange={(e) => pick(e.target.files?.[0])} />
      {!file && <button type="button" className="big" onClick={() => input.current?.click()}>{label ?? t.takePhoto}</button>}
      {file && preview && (
        <div className="take-photo-form">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={preview} alt="" width={160} height={160} style={{ objectFit: "cover", borderRadius: 6 }} />
          <label htmlFor={`photo-caption-${jobId}-${defaultCaption.length}`}>{t.caption}</label>
          <input id={`photo-caption-${jobId}-${defaultCaption.length}`} value={caption} maxLength={200} placeholder={t.captionPlaceholder} onChange={(e) => setCaption(e.target.value)} />
          <div className="row">
            <button type="button" onClick={send} disabled={busy}>{busy ? t.uploading : t.upload}</button>
            <button type="button" className="secondary" onClick={reset} disabled={busy}>{t.discard}</button>
          </div>
        </div>
      )}
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
    </div>
  );
}
