// Which Hover user a new job is assigned to. Hover wants a user of the connected organization (`current_user_id` or
// `current_user_email`). Its OAuth token only names the ORGANIZATION (owner_type "orgs"), so we look the users up once
// (GET /api/v2/users, kept a few minutes) and match by email, case-insensitively.
//   1. the job's estimator, when they are a Hover user;
//   2. else the admin who connected Hover (matched by their CRM email);
//   3. else the first active Hover admin.
import { HoverError, type HoverUser } from "../../integrations/hover/client.ts";

export interface HoverUserDirectory { listUsers(): Promise<HoverUser[]> }

export type Assignee = {
  userId: string; name: string; email: string;
  /** Who the job goes to and why. */
  how: "estimator" | "connecting_admin" | "hover_admin";
};

const INACTIVE = /deactiv|remov|disabled|archiv|delet/i;
const norm = (e: string | null | undefined) => (e ?? "").trim().toLowerCase();
export const hoverUserName = (u: Pick<HoverUser, "firstName" | "lastName" | "email">) => `${u.firstName} ${u.lastName}`.trim() || u.email;

/** The Hover user with this email (case-insensitive). An active user wins over an invited one; deactivated users never match. */
export function findHoverUser(users: readonly HoverUser[], email: string | null | undefined): HoverUser | null {
  const want = norm(email);
  if (!want) return null;
  const hits = users.filter((u) => norm(u.email) === want && !INACTIVE.test(u.state));
  return hits.find((u) => /^activ/i.test(u.state)) ?? hits[0] ?? null;
}

export type AssigneeChoice = { assignee: Assignee | null; estimatorFound: boolean };

export function chooseAssignee(users: readonly HoverUser[], who: { estimatorEmail: string | null; connectingEmail: string | null }): AssigneeChoice {
  const mk = (u: HoverUser, how: Assignee["how"]): Assignee => ({ userId: u.id, name: hoverUserName(u), email: u.email, how });
  const est = findHoverUser(users, who.estimatorEmail);
  if (est) return { assignee: mk(est, "estimator"), estimatorFound: true };
  const conn = findHoverUser(users, who.connectingEmail);
  if (conn) return { assignee: mk(conn, "connecting_admin"), estimatorFound: false };
  const admin = users.find((u) => u.admin && /^activ/i.test(u.state));
  return { assignee: admin ? mk(admin, "hover_admin") : null, estimatorFound: false };
}

/** The user list, fetched at most once per `ttlMs`. A failed fetch is never cached, and concurrent callers share one fetch. */
export function cachedDirectory(inner: HoverUserDirectory, ttlMs = 5 * 60_000, now: () => number = Date.now): HoverUserDirectory & { clear(): void } {
  let cache: { at: number; users: HoverUser[] } | null = null;
  let inflight: Promise<HoverUser[]> | null = null;
  return {
    clear() { cache = null; },
    async listUsers() {
      if (cache && now() - cache.at < ttlMs) return cache.users;
      inflight ??= inner.listUsers().then((users) => { cache = { at: now(), users }; return users; }).finally(() => { inflight = null; });
      return inflight;
    },
  };
}

export type HoverCheck =
  | { ok: true; userCount: number; assignee: { name: string; email: string; how: Assignee["how"] } | null; estimators: { name: string; found: boolean; hoverName: string | null }[] }
  | { ok: false; error: string };

/** "Test Hover job creation": the same lookup a real job uses, without making a job. */
export async function checkHoverAssignment(
  directory: HoverUserDirectory,
  who: { connectingEmail: string | null; estimators: { name: string; email: string }[] },
): Promise<HoverCheck> {
  let users: HoverUser[];
  try { users = await directory.listUsers(); } catch (e) {
    const detail = e instanceof HoverError ? ` (HTTP ${e.httpStatus ?? "?"}${e.detail ? `: ${e.detail}` : ""})` : "";
    return { ok: false, error: `Could not list the users in Hover${detail}` };
  }
  const fallback = chooseAssignee(users, { estimatorEmail: null, connectingEmail: who.connectingEmail }).assignee;
  return {
    ok: true, userCount: users.length,
    assignee: fallback && { name: fallback.name, email: fallback.email, how: fallback.how },
    estimators: who.estimators.map((e) => { const u = findHoverUser(users, e.email); return { name: e.name, found: !!u, hoverName: u ? hoverUserName(u) : null }; }),
  };
}
