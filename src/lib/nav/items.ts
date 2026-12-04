// Who sees which navigation items. Built only from the existing can()/hasRole() checks and each feature's own role
// helper, so the menu never offers a screen the role cannot open. Pure and tested (tests/nav.test.ts).
import { can, hasRole, type Role } from "../auth/roles.ts";
import { canTakeLeads } from "../leads/logic.ts";
import { canManagePayouts } from "../commission/logic.ts";
import { canSeeQueues } from "../queues/selection.ts";
import { reportsFor } from "../reports/access.ts";
import { en } from "../../i18n/en.ts";

export type NavItem = { key: string; href: string; label: string };
export type NavModel = {
  /** The bottom tab bar on phones and tablets. At most 5 entries, counting the "More" slot when `more` is not empty. */
  tabs: NavItem[];
  /** Everything else the role can open. Shown in the sidebar on desktop and behind "More" on a phone. */
  more: NavItem[];
};

export const MAX_TABS = 5;

type Def = { item: NavItem; show: (role: Role) => boolean };
const def = (key: string, href: string, label: string, show: (role: Role) => boolean): Def => ({ item: { key, href, label }, show });

const JOB_LIST_ROLES = ["admin", "estimator", "production_manager", "accounting"] as const;
const SCHEDULE_ROLES = ["admin", "estimator", "production_manager", "crew_leader"] as const;
const COMMISSION_ROLES = ["estimator", "admin", "accounting"] as const;

// In display order.
const CATALOG: Def[] = [
  def("home", "/", en.nav.home, () => true),
  def("jobs", "/jobs", en.nav.jobs, (r) => hasRole(r, JOB_LIST_ROLES)),
  def("newLead", "/leads/new", en.nav.newLead, canTakeLeads),
  def("leads", "/leads", en.nav.leads, canTakeLeads),
  def("review", "/leads/review", en.nav.review, canTakeLeads),
  def("queues", "/queues", en.queues.navLabel, (r) => canSeeQueues(r)),
  def("schedule", "/schedule", en.nav.schedule, (r) => hasRole(r, SCHEDULE_ROLES)),
  def("commissions", "/commissions", en.nav.commissions, (r) => hasRole(r, COMMISSION_ROLES)),
  def("payouts", "/commissions/payouts", en.nav.payouts, canManagePayouts),
  def("reports", "/reports", en.nav.reports, (r) => reportsFor(r).length > 0),
  def("users", "/settings/users", en.nav.users, (r) => can(r, "manageUsers")),
  def("commissionSettings", "/settings/commission", en.nav.commissionSettings, (r) => can(r, "manageCommissionSettings")),
  def("marketing", "/settings/marketing", en.nav.marketing, (r) => r === "admin"),
  def("products", "/settings/products", en.nav.products, (r) => r === "admin"),
  def("assemblies", "/settings/assemblies", en.nav.assemblies, (r) => r === "admin"),
  def("aerial", "/settings/aerial", en.aerial.settings.title, (r) => r === "admin"),
  def("hover", "/settings/hover", en.nav.hover, (r) => r === "admin"),
  def("audit", "/settings/audit", en.nav.audit, (r) => r === "admin"),
  def("mySettings", "/settings/me", en.nav.mySettings, () => true),
];

/** Which items get a bottom tab for each role (the rest go under "More"). */
const TAB_KEYS: Record<Role, readonly string[]> = {
  admin: ["home", "jobs", "queues", "schedule"],
  csr: ["home", "newLead", "leads", "review"],
  estimator: ["home", "jobs", "schedule", "commissions"],
  production_manager: ["home", "jobs", "schedule", "reports"],
  crew_leader: ["home", "schedule"],
  accounting: ["home", "jobs", "queues", "commissions"],
};

export function navFor(role: Role): NavModel {
  const mine = CATALOG.filter((d) => d.show(role)).map((d) => d.item);
  const tabKeys = TAB_KEYS[role];
  return {
    tabs: mine.filter((i) => tabKeys.includes(i.key)),
    more: mine.filter((i) => !tabKeys.includes(i.key)),
  };
}

/** The item whose page the path belongs to: the longest matching href ("/" only matches itself). */
export function activeKey(items: readonly NavItem[], pathname: string): string | null {
  let best: NavItem | null = null;
  for (const i of items) {
    const hit = i.href === "/" ? pathname === "/" : pathname === i.href || pathname.startsWith(`${i.href}/`);
    if (hit && (!best || i.href.length > best.href.length)) best = i;
  }
  return best?.key ?? null;
}
