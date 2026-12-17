"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { SearchResult } from "@/lib/catalog/search.ts";
import { en } from "@/i18n/en.ts";

const DEBOUNCE_MS = 200;
const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

/**
 * Type-ahead product search (server side, 2+ characters, at most 25 results). Arrow keys move, Enter picks, Escape closes.
 * Shows each product's unit and current price. `allowInactive` (admin) adds a "Show inactive" checkbox.
 */
export function ProductPicker(props: {
  /** The picked product's name, shown when the box is not being typed in. */
  selectedLabel: string;
  onPick: (p: SearchResult) => void;
  allowInactive?: boolean;
  label?: string;
  /** Also offer product families ("any color"), listed first. Scope builder and template editor only. */
  families?: boolean;
}) {
  const { selectedLabel, onPick, allowInactive, families } = props;
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [typing, setTyping] = useState(false);
  const [hits, setHits] = useState<SearchResult[]>([]);
  const [state, setState] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [active, setActive] = useState(0);
  const [inactive, setInactive] = useState(false);

  useEffect(() => {
    const text = q.trim();
    if (!typing || text.length < 2) { setHits([]); setState("idle"); return; }
    setState("loading");
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/products/search?q=${encodeURIComponent(text)}${inactive ? "&inactive=1" : ""}${families ? "&families=1" : ""}`, { signal: ctl.signal });
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { products: SearchResult[] };
        setHits(body.products); setActive(0); setState("done");
      } catch (e) {
        if ((e as Error).name !== "AbortError") setState("error");
      }
    }, DEBOUNCE_MS);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [q, typing, inactive, families]);

  function pick(p: SearchResult | undefined) {
    if (!p) return;
    onPick(p);
    setTyping(false); setQ(""); setHits([]); setState("idle");
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") { if (hits.length) { e.preventDefault(); pick(hits[active] ?? hits[0]); } }
    else if (e.key === "ArrowDown" && hits.length) { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
    else if (e.key === "ArrowUp" && hits.length) { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Escape") { setTyping(false); setQ(""); }
  }

  const open = typing && q.trim().length >= 2;
  return (
    <div className="search product-picker">
      <input
        ref={inputRef} type="search" role="combobox" autoComplete="off" spellCheck={false}
        aria-label={props.label ?? en.productSearch.label} aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={open && hits[active] ? `${listId}-${active}` : undefined}
        placeholder={selectedLabel || en.productSearch.placeholder}
        value={typing ? q : selectedLabel}
        onChange={(e) => { setQ(e.target.value); setTyping(true); }}
        onFocus={() => { setTyping(true); setQ(""); }}
        onBlur={() => setTimeout(() => { setTyping(false); setQ(""); }, 150)}
        onKeyDown={onKeyDown}
      />
      {allowInactive && typing && (
        <label className="check small-text">
          <input type="checkbox" checked={inactive} onMouseDown={(e) => e.preventDefault()} onChange={(e) => setInactive(e.target.checked)} /> {en.productSearch.showInactive}
        </label>
      )}
      {open && (
        <ul className="search-results" id={listId} role="listbox">
          {state === "loading" && hits.length === 0 && <li className="search-note">{en.productSearch.searching}</li>}
          {state === "error" && <li className="search-note">{en.productSearch.failed}</li>}
          {state === "done" && hits.length === 0 && <li className="search-note">{en.productSearch.none}</li>}
          {hits.map((p, i) => (
            <li key={`${p.kind ?? "product"}-${p.id}`} id={`${listId}-${i}`} role="option" aria-selected={i === active}>
              <button type="button" tabIndex={-1} className={`search-hit${i === active ? " on" : ""}`} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}>
                {p.kind === "family" ? (
                  <>
                    <strong>{p.name}</strong> <span className="badge">{en.productSearch.anyColor}</span>
                    <span className="search-sub">{en.productSearch.familyLine(p.colors ?? 0, p.unit)}</span>
                  </>
                ) : (<>
                <strong>{p.name}</strong>{!p.active && <span className="muted"> · {en.catalog.inactive}</span>}
                <span className="search-sub">{en.productSearch.line(p.sku, p.unit, money(p.retailCents))}{p.vendorSku ? ` · ${en.productSearch.vendorSku} ${p.vendorSku}` : ""}</span>
                {(p.category || p.vendor) && <span className="search-sub">{[p.category, p.vendor].filter(Boolean).join(" · ")}</span>}
                </>)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
