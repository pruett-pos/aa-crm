// Make sure a job has a Hover job: the estimator never retypes the customer into Hover.
// Same shape as ensureProject (src/lib/companycam/logic.ts): idempotent, safe to call twice at once, NEVER THROWS, records a
// short fixed failure on the job for a retry. The job is always created as Capture Only (see the Hover client): this
// never orders a paid deliverable.
import { HoverError, type HoverErrorKind, type HoverJob, type HoverUser } from "../../integrations/hover/client.ts";
import { chooseAssignee, type HoverUserDirectory } from "./assignee.ts";
import { sameAddress, streetSearchWord } from "../companycam/address.ts";
import { MAX_ATTEMPTS, backoffMinutes, projectName } from "../companycam/logic.ts";
import type { HoverLinkJob, HoverLinkStore } from "./link-types.ts";

const LEASE_SECONDS = 180;
const NO_USER = "No Hover user to assign the job to";

/** The slice of the Hover client this module needs (so tests can fake it). */
export interface HoverLinkClient {
  listJobs(search: string): Promise<HoverJob[]>;
  listUsers(): Promise<HoverUser[]>;
  createJob(a: {
    name: string; assignTo: { email: string } | { userId: string }; externalId: string;
    customer: { name: string; email: string | null; phone: string | null };
    address: { street: string; city: string; state: string; postalCode: string };
  }): Promise<HoverJob>;
}

export type HoverEnsureResult =
  | { status: "linked"; method: "created" | "auto_match"; hoverJobId: string; assignedTo?: string }
  | { status: "already_linked" }
  | { status: "skipped"; reason: "not_found" | "waiting_for_review" | "closed" | "busy" | "gave_up" }
  | { status: "not_configured" }
  | { status: "error"; kind: HoverErrorKind; nextAttemptAt: Date };

export type HoverEnsureDeps = {
  store: HoverLinkStore;
  client: HoverLinkClient | null;
  /** The CRM email of the admin who connected Hover: the assignee when the estimator isn't a Hover user. */
  connectingEmail?: () => Promise<string | null>;
  /** Where Hover's users come from (the real app passes a cached one); defaults to the client. */
  directory?: HoverUserDirectory;
  now?: () => Date;
};

export const hoverName = (job: Pick<HoverLinkJob, "firstName" | "lastName" | "jobNumber" | "divisions">) =>
  projectName({ firstName: job.firstName, lastName: job.lastName, jobNumber: job.jobNumber, divisions: job.divisions });

export async function ensureHoverJob(deps: HoverEnsureDeps, jobId: string, opts: { force?: boolean } = {}): Promise<HoverEnsureResult> {
  const now = (deps.now ?? (() => new Date()))();
  const { store, client } = deps;
  if (!client) return { status: "not_configured" };
  try {
    const peek = await store.getJob(jobId);
    if (!peek) return { status: "skipped", reason: "not_found" };
    if (peek.status === "linked") return { status: "already_linked" };
    if (peek.needsReview) return { status: "skipped", reason: "waiting_for_review" };
    if (peek.stage === "lost" || peek.stage === "cancelled_after_approval") return { status: "skipped", reason: "closed" };
    const job = await store.claim(jobId, now, LEASE_SECONDS, { force: opts.force ?? false, maxAttempts: MAX_ATTEMPTS });
    if (!job) return { status: "skipped", reason: peek.attempts >= MAX_ATTEMPTS && !opts.force ? "gave_up" : "busy" };

    try {
      // Someone may have made this property in Hover already (in the app): use it instead of a duplicate.
      const found = (await client.listJobs(streetSearchWord(job.street))).filter((h) => sameAddress({ street: h.address.street, postalCode: h.address.postalCode }, job));
      const free: HoverJob[] = [];
      for (const h of found) if ((await store.hoverJobOwner(h.id)) === null) free.push(h);
      if (free.length === 1 && (await store.setLinked(jobId, { hoverJobId: free[0].id, webUrl: free[0].webUrl ?? null, method: "auto_match", assignedTo: null }))) {
        return { status: "linked", method: "auto_match", hoverJobId: free[0].id };
      }
      const { job: created, notEstimator } = await createWithAssignee(deps, job);
      // Only recorded when the estimator wasn't a Hover user, so the job page can say who the job went to instead.
      if (!(await store.setLinked(jobId, { hoverJobId: created.id, webUrl: created.webUrl ?? null, method: "created", assignedTo: notEstimator }))) {
        throw new HoverError("server", "Hover job is already linked to another job");
      }
      return { status: "linked", method: "created", hoverJobId: created.id, ...(notEstimator ? { assignedTo: notEstimator } : {}) };
    } catch (e) {
      const kind: HoverErrorKind = e instanceof HoverError ? e.kind : "server";
      const attempts = job.attempts + 1;
      const next = new Date(now.getTime() + backoffMinutes(attempts, kind, e instanceof HoverError ? e.retryAfterSeconds : null) * 60_000);
      // A fixed description plus Hover's own status and message, already stripped of tokens and client data (integrations/hover/errors.ts),
      // so the sync-errors queue shows why Hover refused.
      await store.setError(jobId, { error: describeFailure(kind, e), attempts, nextAttemptAt: next }).catch(() => undefined);
      return { status: "error", kind, nextAttemptAt: next };
    }
  } catch {
    return { status: "error", kind: "server", nextAttemptAt: new Date(now.getTime() + 5 * 60_000) };
  }
}

/**
 * Look up Hover's users once (kept a few minutes) and assign to the estimator's own Hover user, matched by email; if they aren't in
 * Hover, to the admin who connected Hover. `notEstimator` is the name of that other user, for "Estimator not found in Hover".
 * If the user list itself can't be read, fall back to asking Hover to match the estimator's email.
 */
async function createWithAssignee(deps: HoverEnsureDeps, job: HoverLinkJob): Promise<{ job: HoverJob; notEstimator: string | null }> {
  const client = deps.client!;
  const base = {
    name: hoverName(job), externalId: `AA-${job.jobNumber}`,
    customer: { name: `${job.firstName} ${job.lastName}`.trim(), email: job.email, phone: job.phone },
    address: { street: job.street, city: job.city, state: job.state, postalCode: job.zip.slice(0, 5) },
  };
  let users: HoverUser[];
  try {
    users = await (deps.directory ?? client).listUsers();
  } catch (e) {
    if (job.estimatorEmail) return { job: await client.createJob({ ...base, assignTo: { email: job.estimatorEmail } }), notEstimator: null };
    throw e;
  }
  const choice = chooseAssignee(users, { estimatorEmail: job.estimatorEmail, connectingEmail: (await deps.connectingEmail?.().catch(() => null)) ?? null });
  if (!choice.assignee) throw new HoverError("bad_request", NO_USER);
  return {
    job: await client.createJob({ ...base, assignTo: { userId: choice.assignee.userId } }),
    notEstimator: choice.estimatorFound ? null : choice.assignee.name,
  };
}

/** "Hover needs to be connected again (HTTP 403: <what Hover said>)": short, and safe to store and show. */
export function describeFailure(kind: HoverErrorKind, e: unknown): string {
  const base = describe(kind);
  if (!(e instanceof HoverError) || e.httpStatus === null) return base;
  return `${base} (HTTP ${e.httpStatus}${e.detail ? `: ${e.detail}` : ""})`.slice(0, 400);
}

function describe(kind: HoverErrorKind): string {
  return {
    auth: "Hover needs to be connected again", rate_limited: "Hover is rate limiting requests", not_found: "Hover could not find that user or job",
    bad_request: "Hover rejected the job details", server: "Hover had a problem", network: "Could not reach Hover",
  }[kind];
}
