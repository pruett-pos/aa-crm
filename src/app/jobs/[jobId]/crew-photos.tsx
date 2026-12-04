"use client";

import { useCallback, useEffect, useState } from "react";
import type { CrewStrings } from "@/i18n/crew.ts";
import type { PhotosView } from "@/lib/companycam/logic.ts";
import { TakePhoto } from "./production/take-photo.tsx";

/** The crew card's photo strip: latest thumbnails and a big "Take photo" button, in the crew's language. */
export function CrewPhotos({ jobId, t }: { jobId: string; t: CrewStrings }) {
  const [data, setData] = useState<PhotosView | { state: "failed" } | null>(null);
  const [broken, setBroken] = useState<Set<string>>(new Set());
  const load = useCallback(async () => {
    const res = await fetch(`/api/jobs/${jobId}/photos`).catch(() => null);
    setData(res?.ok ? ((await res.json()) as PhotosView) : { state: "failed" });
  }, [jobId]);
  useEffect(() => { void load(); }, [load]);

  const projectUrl = data && (data.state === "ok" || data.state === "error") ? data.projectUrl : null;
  return (
    <section className="panel">
      <h2>{t.job.photos}</h2>
      {data?.state === "ok" && data.photos.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {data.photos.filter((p) => !broken.has(p.id)).map((p) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={p.id} src={p.thumbnailUrl} alt="" width={96} height={96} loading="lazy" referrerPolicy="no-referrer"
              style={{ objectFit: "cover", borderRadius: 4 }} onError={() => setBroken((s) => new Set(s).add(p.id))} />
          ))}
        </div>
      )}
      {data?.state === "ok" && data.photos.length === 0 && <p className="muted">{t.job.noPhotos}</p>}
      {(data?.state === "failed" || data?.state === "error") && <p className="muted">{t.job.photosUnavailable}</p>}
      {projectUrl && <p><a className="tap" href={projectUrl} target="_blank" rel="noopener noreferrer">{t.job.openPhotos}</a></p>}
      <TakePhoto jobId={jobId} t={t.photo} onDone={() => void load()} />
    </section>
  );
}
