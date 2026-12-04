"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { stageLabel } from "@/lib/jobs/stage-display.ts";
import type { SearchHit } from "@/lib/search/types.ts";
import { en } from "@/i18n/en.ts";

const DEBOUNCE_MS = 200;

/** Search as you type. "/" focuses it, Enter opens the first result, arrow keys move, Escape closes. */
export function SearchBox({ variant }: { variant: "sidebar" | "top" }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [state, setState] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  // "/" jumps to the search box from anywhere that is not a text field.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      const input = inputRef.current;
      if (!input || input.offsetParent === null) return; // this copy is hidden at this screen size
      e.preventDefault();
      input.focus();
      input.select();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) { setHits([]); setState("idle"); return; }
    setState("loading");
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(text)}`, { signal: ctl.signal });
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { hits: SearchHit[] };
        setHits(body.hits); setActive(0); setState("done");
      } catch (e) {
        if ((e as Error).name !== "AbortError") setState("error");
      }
    }, DEBOUNCE_MS);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [q]);

  function go(h: SearchHit | undefined) {
    if (!h) return;
    setOpen(false); setQ(""); setHits([]); setState("idle");
    inputRef.current?.blur();
    router.push(`/jobs/${h.jobId}`);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") { e.preventDefault(); go(hits[active] ?? hits[0]); }
    else if (e.key === "ArrowDown" && hits.length) { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
    else if (e.key === "ArrowUp" && hits.length) { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Escape") { setOpen(false); inputRef.current?.blur(); }
  }

  const showPanel = open && q.trim().length >= 2;
  return (
    <div className={`search search-${variant} noprint`} role="search">
      <input
        ref={inputRef} type="search" value={q} autoComplete="off" spellCheck={false}
        placeholder={en.search.placeholder} aria-label={en.search.label}
        aria-expanded={showPanel} aria-controls={`search-results-${variant}`}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={onKeyDown}
      />
      {showPanel && (
        <ul className="search-results" id={`search-results-${variant}`} role="listbox">
          {state === "loading" && hits.length === 0 && <li className="search-note">{en.search.searching}</li>}
          {state === "error" && <li className="search-note">{en.search.failed}</li>}
          {state === "done" && hits.length === 0 && <li className="search-note">{en.search.none}</li>}
          {hits.map((h, i) => (
            <li key={h.jobId} role="option" aria-selected={i === active}>
              <button type="button" className={`search-hit${i === active ? " on" : ""}`} onMouseDown={(e) => e.preventDefault()} onClick={() => go(h)}>
                <strong>{en.jobs.number} {h.jobNumber}</strong>{h.customerName ? ` · ${h.customerName}` : ""}
                <span className="search-sub">{h.address}{h.phone ? ` · ${h.phone}` : ""}</span>
                <span className="search-sub">{stageLabel(h.stage)} · {en.search.matched[h.matchedOn]}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
