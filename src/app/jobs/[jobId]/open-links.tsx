"use client";
import { useRef, useState } from "react";
import { en } from "@/i18n/en.ts";
import { isPhoneOrTablet, type OpenLinks } from "@/lib/links/open.ts";

type Vendor = "hover" | "companycam";
type Props = {
  jobId: string;
  hover: { links: OpenLinks | null; failed: boolean; assignedTo?: string | null };
  companycam: { links: OpenLinks | null; failed: boolean };
};

const NAMES: Record<Vendor, string> = { hover: "Hover", companycam: "CompanyCam" };

/**
 * "Open in Hover" / "Open in CompanyCam". Linked already: opens straight away. Not linked: asks the server to make it from the
 * customer's details first, then opens. A phone or tablet tries the app and, if it is still looking at this page a moment later,
 * offers the web page (a browser cannot tell whether an app is installed, so this is the usual timeout fallback).
 */
export function OpenLinksButtons(props: Props) {
  const [links, setLinks] = useState<Record<Vendor, OpenLinks | null>>({ hover: props.hover.links, companycam: props.companycam.links });
  const [failed, setFailed] = useState<Record<Vendor, boolean>>({ hover: props.hover.failed, companycam: props.companycam.failed });
  const [busy, setBusy] = useState<Vendor | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [webFallback, setWebFallback] = useState<string | null>(null);
  const [newJobUrl, setNewJobUrl] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const t = en.openLinks;

  function goToApp(l: OpenLinks) {
    window.location.href = l.appUrl;
    if (timer.current) clearTimeout(timer.current);
    // If the app took over, the page is hidden by now; if not, the app is probably not installed.
    timer.current = setTimeout(() => { if (document.visibilityState === "visible") setWebFallback(l.webUrl); }, 1500);
  }

  async function open(v: Vendor) {
    setMessage(null); setWebFallback(null); setNewJobUrl(null);
    const mobile = isPhoneOrTablet(navigator.userAgent, navigator.maxTouchPoints);
    const known = links[v];
    if (known) {
      if (mobile) goToApp(known); else window.open(known.webUrl, "_blank", "noopener,noreferrer");
      return;
    }
    // Open the tab now, inside the tap, so a popup blocker allows it; point it at the right page when the server answers.
    const tab = mobile ? null : window.open("", "_blank");
    if (tab) tab.opener = null;
    setBusy(v);
    try {
      const res = await fetch(`/api/jobs/${props.jobId}/${v}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "open" }) }).catch(() => null);
      const body = res ? ((await res.json().catch(() => null)) as { links?: OpenLinks; error?: string; fallback?: { webUrl: string; reason: string } } | null) : null;
      if (res?.ok && body?.fallback && /^https:\/\/[^\s]+$/.test(body.fallback.webUrl)) {
        // Could not create or find the job in Hover: open Hover's own page and say so.
        setFailed((s) => ({ ...s, [v]: true }));
        setMessage(body.fallback.reason === "not_configured" ? t.hoverNotConnectedOpened : t.hoverCreateFailedOpened);
        if (tab) tab.location.href = body.fallback.webUrl; else setNewJobUrl(body.fallback.webUrl);
      } else if (res?.ok && body?.links) {
        setLinks((s) => ({ ...s, [v]: body.links! })); setFailed((s) => ({ ...s, [v]: false }));
        if (tab) tab.location.href = body.links.webUrl; else goToApp(body.links);
      } else {
        tab?.close();
        setFailed((s) => ({ ...s, [v]: true }));
        setMessage(body?.error === "not_configured" ? t.notConnected(NAMES[v]) : body?.error === "waiting_for_review" || body?.error === "closed" ? t.blocked : t.failed(NAMES[v]));
      }
    } finally {
      setBusy(null);
    }
  }

  const label = (v: Vendor) => (busy === v ? t.working : failed[v] && !links[v] ? `${t[v]}: ${t.notLinked}` : t[v]);
  return (
    <section className="open-links noprint" aria-label={`${t.hover} / ${t.companycam}`}>
      <div className="row">
        {(["hover", "companycam"] as const).map((v) => (
          <button key={v} type="button" className="big" disabled={busy !== null} onClick={() => void open(v)}>{label(v)}</button>
        ))}
      </div>
      <p className="muted small-text">{t.linkedHint}</p>
      {props.hover.assignedTo && <p className="muted small-text">{t.estimatorNotInHover(props.hover.assignedTo)}</p>}
      {message && <p role="alert" className="error">{message}</p>}
      {newJobUrl && <p role="status"><a className="tap" href={newJobUrl} target="_blank" rel="noopener noreferrer">{t.openHoverPage}</a></p>}
      {webFallback && <p role="status">{t.noAppHint} <a className="tap" href={webFallback} target="_blank" rel="noopener noreferrer">{t.openWeb}</a></p>}
    </section>
  );
}
