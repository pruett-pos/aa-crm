// Session 15: the Gmail client the receipt agent uses. It can only read, create labels and add a label: no delete,
// trash, send, forward or draft. The service-account JWT is checked with a throwaway key made here (no real secret).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { GMAIL_SCOPES, TOKEN_URL, createTokenSource, serviceAccountFromEnv, signAssertion } from "../src/integrations/gmail/auth.ts";
import { LABELS, createGmailClient, readPayload, searchLabel } from "../src/integrations/gmail/client.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const sa = { clientEmail: "receipts@fake-project.iam.gserviceaccount.com", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), mailbox: "billing@example.test" };
const NOW = new Date("2026-12-07T18:00:00Z");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const b64 = (s: string) => Buffer.from(s).toString("base64url");

test("the JWT is RS256-signed by the service account, acts as billing@, and asks for exactly the three scopes", () => {
  const jwt = signAssertion(sa, NOW);
  const [h, c, sig] = jwt.split(".");
  const v = createVerify("RSA-SHA256");
  v.update(`${h}.${c}`);
  assert.ok(v.verify(publicKey, Buffer.from(sig, "base64url")), "signature verifies with the public key");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url").toString()), { alg: "RS256", typ: "JWT" });
  const claims = JSON.parse(Buffer.from(c, "base64url").toString());
  assert.equal(claims.iss, sa.clientEmail);
  assert.equal(claims.sub, "billing@example.test");
  assert.equal(claims.aud, TOKEN_URL);
  assert.equal(claims.exp - claims.iat, 3600);
  assert.deepEqual(claims.scope.split(" "), ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.labels", "https://www.googleapis.com/auth/gmail.modify"]);
  assert.equal(GMAIL_SCOPES.length, 3);
});

test("the key comes from base64 env; a bad key means off", () => {
  const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;
  const raw = Buffer.from(JSON.stringify({ client_email: sa.clientEmail, private_key: sa.privateKey })).toString("base64");
  assert.deepEqual(serviceAccountFromEnv(env({ GMAIL_MAILBOX: "billing@example.test", GMAIL_SERVICE_ACCOUNT_KEY: raw })), sa);
  assert.equal(serviceAccountFromEnv(env({ GMAIL_MAILBOX: "billing@example.test", GMAIL_SERVICE_ACCOUNT_KEY: "not base64 json" })), null);
  assert.equal(serviceAccountFromEnv(env({ GMAIL_SERVICE_ACCOUNT_KEY: raw })), null);
});

test("the token is fetched once and reused until a minute before it expires", async () => {
  let calls = 0;
  let clock = NOW;
  const tokens = createTokenSource(sa, async (url, init) => {
    calls++;
    assert.equal(url, TOKEN_URL);
    assert.match(String(init?.body), /grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=/);
    return json({ access_token: `t${calls}`, expires_in: 3600 });
  }, () => clock);
  assert.equal(await tokens(), "t1");
  clock = new Date(NOW.getTime() + 58 * 60_000);
  assert.equal(await tokens(), "t1");
  clock = new Date(NOW.getTime() + 59.5 * 60_000);
  assert.equal(await tokens(), "t2");
  const bad = createTokenSource(sa, async () => json({ error: "invalid_grant" }, 400));
  await assert.rejects(bad(), /invalid_grant/);
});

test("only list, read, attachment, labels and add-label are ever called", async () => {
  const seen: { method: string; url: string; body: string | null }[] = [];
  const client = createGmailClient({
    token: async () => "tok",
    fetch: async (url, init) => {
      seen.push({ method: init?.method ?? "GET", url: String(url), body: init?.body ? String(init.body) : null });
      assert.equal((init?.headers as Record<string, string>).authorization, "Bearer tok");
      const u = String(url);
      if (u.includes("/messages?")) return json({ messages: [{ id: "new" }, { id: "old" }] });
      if (u.endsWith("/attachments/a1")) return json({ data: b64("%PDF fake") });
      if (u.includes("/messages/m1?")) {
        return json({ id: "m1", internalDate: String(NOW.getTime()), payload: {
          mimeType: "multipart/mixed", headers: [{ name: "From", value: "Fake Supply <b@fake.test>" }, { name: "Subject", value: "Invoice INV-1" }],
          parts: [{ mimeType: "text/plain", body: { data: b64("Invoice attached. Test Customer, 123 Test St.") } }, { mimeType: "application/pdf", filename: "INV-1.pdf", body: { attachmentId: "a1", size: 9 } }],
        } });
      }
      if (u.endsWith("/labels") && init?.method === "GET") return json({ labels: [{ id: "L1", name: "CRM/Applied" }] });
      if (u.endsWith("/labels")) return json({ id: `new-${JSON.parse(String(init!.body)).name}` });
      if (u.endsWith("/modify")) return json({});
      return json({ error: "unexpected" }, 404);
    },
  });
  assert.deepEqual((await client.listUnprocessed(10)).map((m) => m.id), ["old", "new"], "oldest first");
  const m = await client.getMessage("m1");
  assert.equal(m.subject, "Invoice INV-1");
  assert.match(m.text, /123 Test St/);
  assert.deepEqual(m.attachments, [{ attachmentId: "a1", filename: "INV-1.pdf", mime: "application/pdf", size: 9 }]);
  assert.equal(new TextDecoder().decode(await client.getAttachment("m1", "a1")), "%PDF fake");
  const labels = await client.ensureLabels();
  assert.deepEqual(labels, { applied: "L1", review: "new-CRM/Needs review", notReceipt: "new-CRM/Not a receipt" });
  await client.addLabel("m1", "L1");

  const q = decodeURIComponent(seen[0].url.split("q=")[1]);
  assert.equal(q, "in:inbox -label:crm-applied -label:crm-needs-review -label:crm-not-a-receipt");
  for (const s of seen) {
    assert.ok(s.url.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/"), s.url);
    const path = s.url.replace("https://gmail.googleapis.com/gmail/v1/users/me", "").split("?")[0];
    const allowed = (s.method === "GET" && /^\/(messages|messages\/[^/]+|messages\/[^/]+\/attachments\/[^/]+|labels)$/.test(path))
      || (s.method === "POST" && (path === "/labels" || /^\/messages\/[^/]+\/modify$/.test(path)));
    assert.ok(allowed, `${s.method} ${path} is not an allowed call`);
    assert.ok(!/trash|delete|send|draft|forward|batchDelete|import|insert/i.test(path), path);
  }
  const modify = seen.find((s) => s.url.endsWith("/modify"))!;
  assert.deepEqual(JSON.parse(modify.body!), { addLabelIds: ["L1"] }, "only adds a label: never removes INBOX or UNREAD");
  const methods = Object.keys(client).sort();
  assert.deepEqual(methods, ["addLabel", "ensureLabels", "getAttachment", "getMessage", "listUnprocessed"], "the client has no other calls");
});

test("label names and their search form", () => {
  assert.deepEqual(Object.values(LABELS), ["CRM/Applied", "CRM/Needs review", "CRM/Not a receipt"]);
  assert.equal(searchLabel("CRM/Needs review"), "crm-needs-review");
  const p = readPayload({ mimeType: "text/html", body: { data: b64("<p>Total <b>$10</b></p>") } } as Parameters<typeof readPayload>[0]);
  assert.match(p.text, /Total/);
});
