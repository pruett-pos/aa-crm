// Wires the receipt agent to Gmail, Claude and Postgres. Off (null) unless GMAIL_MAILBOX, GMAIL_SERVICE_ACCOUNT_KEY and
// ANTHROPIC_API_KEY are all set.
import { extractorFromEnv } from "../../integrations/anthropic/extract.ts";
import { createTokenSource, serviceAccountFromEnv } from "../../integrations/gmail/auth.ts";
import { createGmailClient } from "../../integrations/gmail/client.ts";
import { withKnownParsers } from "../../integrations/receipt-parsers/index.ts";
import { getDb } from "../db.ts";
import { auditCosts, getCostStore } from "./index.ts";
import { createPrismaAgentStore } from "./agent-prisma-store.ts";
import type { AgentDeps, AgentStore } from "./agent.ts";

const g = globalThis as unknown as { __aaAgentStore?: AgentStore };
export function getAgentStore(): AgentStore {
  return (g.__aaAgentStore ??= createPrismaAgentStore(getDb()));
}

/** Why the agent can't run, in plain words, or null when it is set up. */
export function agentOffReason(env: NodeJS.ProcessEnv = process.env): string | null {
  const missing = [
    !env.GMAIL_MAILBOX && "GMAIL_MAILBOX",
    !env.GMAIL_SERVICE_ACCOUNT_KEY && "GMAIL_SERVICE_ACCOUNT_KEY",
    !env.ANTHROPIC_API_KEY && "ANTHROPIC_API_KEY",
  ].filter(Boolean);
  if (missing.length) return `not set up (${missing.join(", ")} missing)`;
  if (!serviceAccountFromEnv(env)) return "GMAIL_SERVICE_ACCOUNT_KEY is not a valid base64 service account key";
  return null;
}

export function realAgentDeps(env: NodeJS.ProcessEnv = process.env): AgentDeps | null {
  const sa = serviceAccountFromEnv(env);
  const extract = extractorFromEnv(env);
  if (!sa || !extract) return null;
  return { mail: createGmailClient({ token: createTokenSource(sa) }), extract: withKnownParsers(extract), costs: getCostStore(), agent: getAgentStore(), audit: auditCosts };
}
