"use client";

import Link from "next/link";
import { useState } from "react";
import { usePathname } from "next/navigation";
import { activeKey, type NavItem } from "@/lib/nav/items.ts";
import { en } from "@/i18n/en.ts";

/** A count on a nav item, read out in full by screen readers ("2 material lists to complete"). */
function Badge({ item }: { item: NavItem }) {
  if (!item.badge) return null;
  return <span className="nav-badge" aria-label={item.badge.label} title={item.badge.label}>{item.badge.count}</span>;
}

/** Desktop sidebar list: every item the role can open. */
export function SidebarLinks({ items }: { items: NavItem[] }) {
  const current = activeKey(items, usePathname());
  return (
    <nav aria-label={en.nav.label}>
      <ul className="nav-list">
        {items.map((i) => (
          <li key={i.key}>
            <Link href={i.href} className={`nav-item${current === i.key ? " on" : ""}`} aria-current={current === i.key ? "page" : undefined}>
              {i.label}<Badge item={i} />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Phone and tablet bottom bar: the role's tabs, plus "More" for the rest. */
export function TabBar({ tabs, more, children }: { tabs: NavItem[]; more: NavItem[]; children?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const current = activeKey([...tabs, ...more], usePathname());
  const moreOn = more.some((i) => i.key === current);
  return (
    <>
      {open && (
        <div className="more-sheet noprint" role="dialog" aria-label={en.nav.more}>
          <ul className="nav-list">
            {more.map((i) => (
              <li key={i.key}>
                <Link href={i.href} className={`nav-item${current === i.key ? " on" : ""}`} onClick={() => setOpen(false)}>{i.label}<Badge item={i} /></Link>
              </li>
            ))}
          </ul>
          {children}
          <button type="button" className="secondary sheet-close" onClick={() => setOpen(false)}>{en.nav.close}</button>
        </div>
      )}
      <nav className="tabbar noprint" aria-label={en.nav.label}>
        {tabs.map((i) => (
          <Link key={i.key} href={i.href} className={`tab-item${current === i.key ? " on" : ""}`} aria-current={current === i.key ? "page" : undefined} onClick={() => setOpen(false)}>
            {i.label}<Badge item={i} />
          </Link>
        ))}
        {more.length > 0 && (
          <button type="button" className={`tab-item${moreOn || open ? " on" : ""}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {en.nav.more}
          </button>
        )}
      </nav>
    </>
  );
}
