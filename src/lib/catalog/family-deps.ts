import { recordAudit } from "../audit/index.ts";
import type { AuthUser } from "../auth/store.ts";
import type { FamilyAudit } from "./families.ts";
import { getFamilyStore } from "./index.ts";

/** The real family store, with audit entries recorded as this admin. */
export function familyDeps(user: AuthUser) {
  const audit: FamilyAudit = (e) => recordAudit(user, { ...e, entityType: "product_family" });
  return { store: getFamilyStore(), audit };
}
