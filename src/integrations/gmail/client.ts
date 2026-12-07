// The receipt agent's whole view of Gmail. It can list and read messages, download attachments, create the CRM/ labels
// and ADD a label to a message. Nothing else: there is deliberately no delete, trash, send, forward, draft or
// remove-label call here, and tests check every URL this client can request.
import type { FetchLike } from "../companycam/client.ts";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

export const LABELS = { applied: "CRM/Applied", review: "CRM/Needs review", notReceipt: "CRM/Not a receipt" } as const;
export type LabelKey = keyof typeof LABELS;
export const searchLabel = (name: string) => name.toLowerCase().replace(/[\s/]+/g, "-");

export type MessageSummary = { id: string };
export type Attachment = { attachmentId: string; filename: string; mime: string; size: number };
export type Message = { id: string; from: string; subject: string; date: string; receivedAt: Date | null; text: string; attachments: Attachment[] };

export class GmailError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

type Part = { mimeType?: string; filename?: string; headers?: { name: string; value: string }[]; body?: { data?: string; attachmentId?: string; size?: number }; parts?: Part[] };

const decode = (data: string) => Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64");
const stripHtml = (html: string) => html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ");

/** Flattens a Gmail message payload into its text (plain preferred, else HTML stripped) and its attachments. */
export function readPayload(payload: Part): { text: string; attachments: Attachment[] } {
  const plain: string[] = [];
  const html: string[] = [];
  const attachments: Attachment[] = [];
  const walk = (p: Part) => {
    if (p.filename && p.body?.attachmentId) {
      attachments.push({ attachmentId: p.body.attachmentId, filename: p.filename, mime: (p.mimeType ?? "application/octet-stream").toLowerCase(), size: p.body.size ?? 0 });
    } else if (p.mimeType === "text/plain" && p.body?.data) plain.push(decode(p.body.data).toString("utf8"));
    else if (p.mimeType === "text/html" && p.body?.data) html.push(stripHtml(decode(p.body.data).toString("utf8")));
    for (const c of p.parts ?? []) walk(c);
  };
  walk(payload);
  return { text: (plain.length ? plain : html).join("\n").trim(), attachments };
}

export function createGmailClient(cfg: { token: () => Promise<string>; fetch?: FetchLike }) {
  const doFetch: FetchLike = cfg.fetch ?? ((u, i) => fetch(u, i));
  async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const res = await doFetch(`${API}${path}`, {
      method, headers: { authorization: `Bearer ${await cfg.token()}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw new GmailError(res.status, `gmail ${method} ${path.split("?")[0]} -> ${res.status}`);
    return (await res.json()) as T;
  }

  return {
    /** Inbox messages that carry none of the CRM/ labels, oldest first (Gmail returns newest first). */
    async listUnprocessed(max: number): Promise<MessageSummary[]> {
      // Gmail search writes a label's spaces and slashes as hyphens ("CRM/Needs review" -> crm-needs-review).
      const q = `in:inbox ${Object.values(LABELS).map((l) => `-label:${searchLabel(l)}`).join(" ")}`;
      const out = await call<{ messages?: MessageSummary[] }>("GET", `/messages?maxResults=${Math.min(Math.max(max, 1), 100)}&q=${encodeURIComponent(q)}`);
      return (out.messages ?? []).reverse();
    },
    async getMessage(id: string): Promise<Message> {
      const m = await call<{ id: string; internalDate?: string; payload: Part }>("GET", `/messages/${encodeURIComponent(id)}?format=full`);
      const h = (name: string) => m.payload.headers?.find((x) => x.name.toLowerCase() === name)?.value ?? "";
      const { text, attachments } = readPayload(m.payload);
      return { id: m.id, from: h("from"), subject: h("subject"), date: h("date"), receivedAt: m.internalDate ? new Date(Number(m.internalDate)) : null, text, attachments };
    },
    async getAttachment(messageId: string, attachmentId: string): Promise<Uint8Array> {
      const a = await call<{ data: string }>("GET", `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`);
      return new Uint8Array(decode(a.data));
    },
    /** The ids of the three CRM/ labels, creating any that are missing. */
    async ensureLabels(): Promise<Record<LabelKey, string>> {
      const existing = (await call<{ labels?: { id: string; name: string }[] }>("GET", "/labels")).labels ?? [];
      const out = {} as Record<LabelKey, string>;
      for (const key of Object.keys(LABELS) as LabelKey[]) {
        const found = existing.find((l) => l.name === LABELS[key]);
        out[key] = found ? found.id : (await call<{ id: string }>("POST", "/labels", { name: LABELS[key], labelListVisibility: "labelShow", messageListVisibility: "show" })).id;
      }
      return out;
    },
    /** Adds one label. Only addLabelIds is ever sent: nothing is removed, moved or marked read. */
    async addLabel(messageId: string, labelId: string): Promise<void> {
      await call("POST", `/messages/${encodeURIComponent(messageId)}/modify`, { addLabelIds: [labelId] });
    },
  };
}
export type GmailClient = ReturnType<typeof createGmailClient>;
