// Thin Hover client (API v3, https://hover.to/api/v3). Everything Hover-specific lives in this folder.
// Never import this from UI code; go through the API routes.
//
// Verified from developers.hover.to: GET /api/v3/jobs (search, per, page; each job has a models list), and
// GET /api/v3/models/{model_id}/artifacts/measurements.json?version=full_json. Not documented there, so not assumed:
// rate limits and Retry-After (honored if sent).

const DEFAULT_BASE = "https://hover.to";

import { withTimeout } from "../../lib/http/timeout.ts";
import { hoverErrorDetail } from "./errors.ts";
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export type IntegrationLog = (e: { status: "ok" | "error"; payload?: unknown; error?: string }) => Promise<void>;

export type HoverErrorKind = "auth" | "rate_limited" | "not_found" | "bad_request" | "server" | "network";

export class HoverError extends Error {
  kind: HoverErrorKind;
  retryAfterSeconds: number | null;
  /** The HTTP status Hover answered with, when it answered. */
  httpStatus: number | null;
  /** What Hover said, with tokens and client data removed (see errors.ts). Safe to store. */
  detail: string | null;
  constructor(kind: HoverErrorKind, message: string, retryAfterSeconds: number | null = null, extra: { httpStatus?: number | null; detail?: string | null } = {}) {
    super(message);
    this.kind = kind;
    this.retryAfterSeconds = retryAfterSeconds;
    this.httpStatus = extra.httpStatus ?? null;
    this.detail = extra.detail ?? null;
  }
}

export type HoverJob = {
  id: string;
  /** The page for this job on hover.to when Hover gave one (the 3D link in the create reply, or a model's design-studio url). */
  webUrl?: string | null;
  name: string | null;
  /** completed, draft or failed */
  state: string;
  externalId: string | null;
  address: { street: string | null; city: string | null; state: string | null; postalCode: string | null };
  models: { id: string; state: string }[];
};

/** A person in the connected Hover organization (GET /api/v2/users). `id` is what `current_user_id` takes. */
export type HoverUser = { id: string; email: string; firstName: string; lastName: string; state: string; admin: boolean };

export type HoverConfig = {
  /** A current access token; with `forceRefresh` it must get a new one (used once after a 401). */
  getAccessToken: (forceRefresh: boolean) => Promise<string>;
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
  log?: IntegrationLog;
};

/* eslint-disable @typescript-eslint/no-explicit-any */
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const id = (v: unknown): string => (v === undefined || v === null ? "" : String(v));

function normalizeUser(u: any): HoverUser | null {
  const uid = id(u?.id), email = str(u?.email);
  if (!uid || !email) return null;
  return { id: uid, email, firstName: str(u.first_name) ?? "", lastName: str(u.last_name) ?? "", state: str(u.aasm_state) ?? "unknown", admin: u.acl_template === "admin" };
}

function normalizeJob(j: any): HoverJob {
  const jid = id(j?.id);
  if (!jid) throw new HoverError("server", "Unexpected response from Hover");
  const a = j.address ?? {};
  return {
    id: jid, name: str(j.name), state: str(j.reconstruction_state) ?? "unknown", externalId: str(j.external_identifier),
    address: { street: str(a.location_line_1), city: str(a.city), state: str(a.region), postalCode: str(a.postal_code) },
    models: (Array.isArray(j.models) ? j.models : []).flatMap((m: any) => (id(m?.id) ? [{ id: id(m.id), state: str(m.state) ?? "unknown" }] : [])),
  };
}

export function createHoverClient(cfg: HoverConfig) {
  const base = (cfg.baseUrl ?? DEFAULT_BASE).replace(/\/+$/, "");
  const doFetch: FetchLike = cfg.fetch ?? ((u, i) => fetch(u, i));
  const timeoutMs = cfg.timeoutMs ?? 15_000;
  const log: IntegrationLog = async (e) => { try { await cfg.log?.(e); } catch { /* logging never changes the outcome */ } };

  type Req = { method: "GET" | "POST"; path: string; query?: Record<string, string | number>; form?: Record<string, string> };

  async function request(r: Req, retried = false): Promise<any> {
    const query = r.query ?? {};
    const qs = Object.keys(query).length ? `?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString()}` : "";
    // The log records the endpoint only: no token, no search text (which can be an address), no ids, no form fields (names, phones, emails).
    const endpoint = `${r.method} ${r.path.replace(/\/models\/[^/]+/, "/models/:id").replace(/\/jobs\/[^/]+/, "/jobs/:id")}`;
    let res: Response;
    try {
      const token = await cfg.getAccessToken(retried);
      const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
      let body: FormData | undefined;
      if (r.form) { body = new FormData(); for (const [k, v] of Object.entries(r.form)) body.append(k, v); }
      res = await withTimeout(timeoutMs, (signal) => doFetch(`${base}${r.path}${qs}`, { method: r.method, headers, body, signal }));
    } catch (e) {
      if (e instanceof HoverError) { await log({ status: "error", payload: { endpoint }, error: e.kind }); throw e; }
      await log({ status: "error", payload: { endpoint }, error: "network" });
      throw new HoverError("network", "Could not reach Hover");
    }
    if (res.status === 401 && !retried) return request(r, true);       // the token may have just been rotated: try once with a fresh one
    if (!res.ok) {
      const retry = Number(res.headers.get("retry-after"));
      const kind: HoverErrorKind = res.status === 401 || res.status === 403 ? "auth" : res.status === 404 ? "not_found" : res.status === 429 ? "rate_limited" : res.status >= 500 ? "server" : "bad_request";
      // What Hover said, with the values we sent (and anything that looks like a token, email or phone) taken out.
      const sent = [...Object.values(r.form ?? {}), ...Object.values(query).map(String)];
      const detail = hoverErrorDetail(await res.text().catch(() => ""), sent);
      await log({ status: "error", payload: { endpoint, httpStatus: res.status, ...(detail ? { message: detail } : {}) }, error: kind });
      throw new HoverError(kind, `Hover returned HTTP ${res.status}`, Number.isFinite(retry) && retry > 0 ? retry : null, { httpStatus: res.status, detail: detail || null });
    }
    try {
      const body = await res.json();
      await log({ status: "ok", payload: { endpoint, httpStatus: res.status } });
      return body;
    } catch {
      await log({ status: "error", payload: { endpoint, httpStatus: res.status }, error: "server" });
      throw new HoverError("server", "Unexpected response from Hover");
    }
  }
  const get = (path: string, query: Record<string, string | number> = {}) => request({ method: "GET", path, query });

  return {
    /** Jobs whose name, address or user match (Hover needs at least 3 characters). One page of up to `per` jobs. */
    async listJobs(search: string, per = 25): Promise<HoverJob[]> {
      const q = search.trim();
      if (q.length < 3) return [];
      const j = await get("/api/v3/jobs", { search: q.slice(0, 100), per: Math.min(100, Math.max(1, per)) });
      return (Array.isArray(j?.results) ? j.results : []).map(normalizeJob);
    },

    /**
     * Everyone in the connected organization (GET /api/v2/users, 100 a page, at most 10 pages). The OAuth token's own `owner_id` is the
     * ORGANIZATION's id, not a user's, so a user id for `current_user_id` has to come from here.
     */
    async listUsers(): Promise<HoverUser[]> {
      const out: HoverUser[] = [];
      for (let page = 1; page <= 10; page++) {
        const j = await get("/api/v2/users", { per_page: 100, page });
        for (const u of Array.isArray(j?.results) ? j.results : []) { const n = normalizeUser(u); if (n) out.push(n); }
        const totalPages = Number(j?.pagination?.total_pages);
        if (!Number.isFinite(totalPages) || page >= totalPages) break;
      }
      return out;
    },

    /** One job by id (state, models, address). */
    async getJob(jobId: string): Promise<HoverJob> {
      return normalizeJob(await get(`/api/v3/jobs/${encodeURIComponent(jobId)}`));
    },

    /**
     * Make a shell job in Hover for the estimator to capture on site (POST /api/v1/jobs, "Create a Job"). It sends no invite to anyone.
     * The deliverable is ALWAYS Capture Only (7): Hover charges when a Roof Only or Complete deliverable is ordered, never for a
     * capture-only shell, and this client has no way to order one. `suppress_email` keeps Hover from emailing the homeowner.
     */
    async createJob(a: { name: string; assignTo: { email: string } | { userId: string }; externalId: string; customer: { name: string; email: string | null; phone: string | null }; address: { street: string; city: string; state: string; postalCode: string } }): Promise<HoverJob> {
      const form: Record<string, string> = {
        "job[name]": a.name, "job[deliverable_id]": String(CAPTURE_ONLY_DELIVERABLE_ID), "job[external_identifier]": a.externalId, "job[suppress_email]": "true",
        "job[customer_name]": a.customer.name, "job[location_line_1]": a.address.street, "job[location_city]": a.address.city,
        "job[location_region]": a.address.state, "job[location_postal_code]": a.address.postalCode, "job[location_country]": "US",
      };
      if (a.customer.email) form["job[customer_email]"] = a.customer.email;
      if (a.customer.phone) form["job[customer_phone]"] = a.customer.phone;
      if ("email" in a.assignTo) form.current_user_email = a.assignTo.email; else form.current_user_id = a.assignTo.userId;
      const j = await request({ method: "POST", path: "/api/v1/jobs", form });
      const job = j?.job ?? j;
      const out = normalizeJob({ ...job, reconstruction_state: job?.state ?? job?.reconstruction_state, address: job?.address ?? { location_line_1: job?.location_line_1, city: job?.location_city, region: job?.location_region, postal_code: job?.location_postal_code } });
      const web = job?.machete_blob?.OptInFeature?.designProUrl;
      return { ...out, webUrl: typeof web === "string" && web.startsWith("https://") ? web : null };
    },

    /** The full measurements JSON for a model, as Hover sends it. Parsing and checking happen in src/lib/measurements. */
    async getMeasurements(modelId: string): Promise<unknown> {
      return get(`/api/v3/models/${encodeURIComponent(modelId)}/artifacts/measurements.json`, { version: "full_json" });
    },
  };
}

/** Hover deliverable 7: "Capture Only, Photos Only". Ordering a paid deliverable (2 or 3) is the estimator's choice in the Hover app. */
export const CAPTURE_ONLY_DELIVERABLE_ID = 7;

export type HoverClient = ReturnType<typeof createHoverClient>;
