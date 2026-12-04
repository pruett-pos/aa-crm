// Make sure a job has a Hover job: the estimator never retypes the customer into Hover.
// Same shape as ensureProject (src/lib/companycam/logic.ts): idempotent, safe to call twice at once, NEVER THROWS, records a
// short fixed failure on the job for a retry. The job is always created as Capture Only (see the Hover client): this
// never orders a paid deliverable.
import { HoverError, type HoverErrorKind, type HoverJob } from "../../integrations/hover/client.ts";
import { sameAddress, streetSearchWord } from "../companycam/address.ts";
import { MAX_ATTEMPTS, backoffMinutes, projectName } from "../companycam/logic.ts";
import type { HoverLinkJob, HoverLinkStore } from "./link-types.ts";

const LEASE_SECONDS = 180;
const NO_USER = "No Hover user to assign the job to";

/** The slice of the Hover client this module needs (so tests can fake it). */
export interface HoverLinkClient {
  listJobs(search: string): Promise<HoverJob[]>;
  createJob(a: {
    name: string; assignTo: { email: string } | { userId: string }; externalId: string;
    customer: { name: string; email: string | null; phone: string | null };
    address: { street: string; city: string; state: string; postalCode: string };
  }): Promise<HoverJob>;
}

export type HoverEnsureResult =
  | { status: "linked"; method: "created" | "auto_match"; hoverJobId: string }
  | { status: "already_linked" }
  | { status: "skipped"; reason: "not_found" | "waiting_for_review" | "closed" | "busy" | "gave_up" }
  | { status: "not_configured" }
  | { status: "error"; kind: HoverErrorKind; nextAttemptAt: Date };

export type HoverEnsureDeps = {
  store: HoverLinkStore;
  client: HoverLinkClient | null;
  /** The Hover user id of whoever connected Hover: used when Hover has no user with the estimator's email. */
  fallbackUserId?: () => Promise<string | null>;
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
      if (free.length === 1 && (await store.setLinked(jobId, { hoverJobId: free[0].id, webUrl: free[0].webUrl ?? null, method: "auto_match" }))) {
        return { status: "linked", method: "auto_match", hoverJobId: free[0].id };
      }
      const created = await createWithAssignee(deps, job);
      if (!(await store.setLinked(jobId, { hoverJobId: created.id, webUrl: created.webUrl ?? null, method: "created" }))) {
        throw new HoverError("server", "Hover job is already linked to another job");
      }
      return { status: "linked", method: "created", hoverJobId: created.id };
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

/** Assign to the estimator's own Hover login (their CRM email); if Hover rejects that user, once more to whoever connected Hover. */
async function createWithAssignee(deps: HoverEnsureDeps, job: HoverLinkJob): Promise<HoverJob> {
  const client = deps.client!;
  const base = {
    name: hoverName(job), externalId: `AA-${job.jobNumber}`,
    customer: { name: `${job.firstName} ${job.lastName}`.trim(), email: job.email, phone: job.phone },
    address: { street: job.street, city: job.city, state: job.state, postalCode: job.zip.slice(0, 5) },
  };
  const fallback = async () => {
    const id = (await deps.fallbackUserId?.()) ?? null;
    if (!id) throw new HoverError("bad_request", NO_USER);
    return client.createJob({ ...base, assignTo: { userId: id } });
  };
  if (!job.estimatorEmail) return fallback();
  try {
    return await client.createJob({ ...base, assignTo: { email: job.estimatorEmail } });
  } catch (e) {
    // Hover answers 401/403 as well when the estimator's email is not a user in the connected organization: try the connecting user once.
    if (e instanceof HoverError && (e.kind === "bad_request" || e.kind === "not_found" || e.kind === "auth")) {
      try { return await fallback(); } catch (e2) { throw e2 instanceof HoverError && e2.message === NO_USER ? e : e2; }
    }
    throw e;
  }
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
