import { CompanyCamError, type CompanyCamClient } from "../../integrations/companycam/client.ts";
import { dropHandoff, putHandoff } from "./handoff.ts";
import { clearPhotoCache } from "./logic.ts";
import type { CompanyCamStore } from "./types.ts";

export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const CAPTION_MAX = 200;
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

export type UploadErrorCode = "not_configured" | "not_linked" | "bad_type" | "too_large" | "empty" | "busy" | "service_error";
export class UploadError extends Error {
  code: UploadErrorCode;
  constructor(code: UploadErrorCode) { super(code); this.code = code; }
}

/** Clean a caption: no control characters, collapsed spaces, capped length. */
export const cleanCaption = (raw: string): string => raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, CAPTION_MAX);

/**
 * Send a photo to the job's CompanyCam project. The bytes are parked for CompanyCam to download from `handoffUrl(token)`
 * and removed afterwards. A caption that fails to save does not undo the photo: `captionSaved` says what happened.
 */
export async function uploadJobPhoto(a: {
  store: CompanyCamStore; client: CompanyCamClient | null; jobId: string;
  bytes: Uint8Array; type: string; caption: string; handoffUrl: (token: string) => string; now?: () => Date;
}): Promise<{ photoId: string; captionSaved: boolean }> {
  if (!a.client) throw new UploadError("not_configured");
  if (!(PHOTO_TYPES as readonly string[]).includes(a.type)) throw new UploadError("bad_type");
  if (a.bytes.byteLength === 0) throw new UploadError("empty");
  if (a.bytes.byteLength > PHOTO_MAX_BYTES) throw new UploadError("too_large");
  const job = await a.store.getJob(a.jobId);
  if (!job || job.status !== "linked" || !job.projectId) throw new UploadError("not_linked");

  const token = putHandoff(a.bytes, a.type);
  if (!token) throw new UploadError("busy");
  try {
    let photoId: string;
    try {
      photoId = (await a.client.uploadPhoto(job.projectId, { uri: a.handoffUrl(token), capturedAt: (a.now ?? (() => new Date()))() })).id;
    } catch (e) {
      throw new UploadError(e instanceof CompanyCamError && e.kind === "auth" ? "not_configured" : "service_error");
    }
    clearPhotoCache();
    const caption = cleanCaption(a.caption);
    let captionSaved = true;
    if (caption) captionSaved = await a.client.addPhotoCaption(photoId, caption).then(() => true, () => false);
    return { photoId, captionSaved };
  } finally {
    dropHandoff(token);
  }
}
