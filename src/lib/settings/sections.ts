// The one list of settings pages. The Settings index (/settings) is built from it, so nobody is offered a page they cannot open.
// Each `show` is the same check the page itself makes. tests/settings-index.test.ts fails if a page under src/app/settings is missing here.
import { can, type Role } from "../auth/roles.ts";
import { canSetSchedule } from "../commission/logic.ts";
import { en } from "../../i18n/en.ts";

export type SettingsSection = { key: string; href: string; title: string; description: string; show: (role: Role) => boolean };
const admin = (r: Role) => r === "admin";
const d = en.settingsIndex.descriptions;

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { key: "users", href: "/settings/users", title: en.nav.users, description: d.users, show: (r) => can(r, "manageUsers") },
  { key: "commission", href: "/settings/commission", title: en.nav.commissionSettings, description: d.commission, show: canSetSchedule },
  { key: "marketing", href: "/settings/marketing", title: en.nav.marketing, description: d.marketing, show: admin },
  { key: "products", href: "/settings/products", title: en.nav.products, description: d.products, show: admin },
  { key: "templates", href: "/settings/templates", title: en.nav.templates, description: d.templates, show: admin },
  { key: "xactimate", href: "/settings/xactimate", title: en.nav.xactimateMappings, description: d.xactimate, show: admin },
  { key: "aerial", href: "/settings/aerial", title: en.aerial.settings.title, description: d.aerial, show: admin },
  { key: "hover", href: "/settings/hover", title: en.nav.hover, description: d.hover, show: admin },
  { key: "audit", href: "/settings/audit", title: en.nav.audit, description: d.audit, show: admin },
  { key: "me", href: "/settings/me", title: en.nav.mySettings, description: d.me, show: () => true },
];

export const settingsFor = (role: Role): SettingsSection[] => SETTINGS_SECTIONS.filter((s) => s.show(role));
