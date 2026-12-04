// Where "Open in Hover" and "Open in CompanyCam" go. Pure, so it is tested without a browser.
// Deep links are the vendors' documented ones: Hover `hihover://{company}/details/identifier/{job_id}` (the company part is any
// string) and CompanyCam `ccam://projects/{project_id}`. The web address is the one the vendor gave us, else a documented fallback.

export type OpenLinks = { appUrl: string; webUrl: string };

const ID = /^[A-Za-z0-9_-]{1,40}$/;
/** Hover's company segment is an arbitrary label, not mapped to an organization. */
const HOVER_APP_LABEL = "aaexteriorgroup";

const httpsOrNull = (u: string | null | undefined) => (typeof u === "string" && /^https:\/\/[^\s]+$/.test(u) ? u : null);

/** Null when the id is not a plain id (nothing odd is ever put in a link). */
export function hoverLinks(hoverJobId: string, webUrl: string | null): OpenLinks | null {
  if (!ID.test(hoverJobId)) return null;
  return {
    appUrl: `hihover://${HOVER_APP_LABEL}/details/identifier/${hoverJobId}`,
    // Hover documents no stable job page; its create reply carries the job's 3D link, which is the fallback.
    webUrl: httpsOrNull(webUrl) ?? `https://hover.to/3d/${hoverJobId}`,
  };
}

/**
 * Hover's own page for adding a property in the browser: where "Open in Hover" lands when the CRM cannot create the job itself.
 * (Hover's docs name the Properties page as where jobs appear; they document no direct "new job" address.)
 */
export const HOVER_NEW_JOB_URL = "https://hover.to/properties";

/** What "Open in Hover" answers when the Hover job could not be created or found: Hover's own page, and why. */
export function hoverFallback(reason: "not_configured" | "service_error", kind?: string) {
  return { webUrl: HOVER_NEW_JOB_URL, reason, ...(kind ? { kind } : {}) };
}

export function companyCamLinks(projectId: string, projectUrl: string | null): OpenLinks | null {
  if (!ID.test(projectId)) return null;
  return { appUrl: `ccam://projects/${projectId}`, webUrl: httpsOrNull(projectUrl) ?? "https://app.companycam.com/" };
}

/** A phone or tablet. iPadOS reports itself as a Mac, so touch support settles that one. */
export function isPhoneOrTablet(ua: string, maxTouchPoints = 0): boolean {
  if (/iPhone|iPad|iPod|Android/i.test(ua)) return true;
  return /Macintosh/i.test(ua) && maxTouchPoints > 1;
}
