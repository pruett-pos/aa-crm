import { Resend } from "resend";

/** Email the customer their signed contract. Throws on failure; the caller decides how to report it. */
export async function sendSignedContract(to: string, customerName: string, jobNumber: number, pdf: Uint8Array): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    if (process.env.NODE_ENV === "production") throw new Error("RESEND_API_KEY is not set");
    console.log(`[dev] signed contract for job ${jobNumber} would be emailed to ${to} (${pdf.length} bytes)`);
    return;
  }
  const from = process.env.EMAIL_FROM;
  if (!from) throw new Error("EMAIL_FROM is not set");
  const { error } = await new Resend(apiKey).emails.send({
    from,
    to,
    subject: `Your signed contract with A&A Exterior Group (job ${jobNumber})`,
    text: `Hello ${customerName},\n\nThank you for choosing A&A Exterior Group. Your signed contract is attached. Please keep it for your records.`,
    attachments: [{ filename: `contract-job-${jobNumber}-signed.pdf`, content: Buffer.from(pdf) }],
  });
  if (error) throw new Error(`Resend failed: ${error.message}`);
}

/** Email the customer their invoice. Throws on failure; the caller records it and decides how to report it. */
export async function sendInvoiceEmail(a: {
  to: string; customerName: string; invoiceNumber: number; jobNumber: number; balanceCents: number; pdf: Uint8Array;
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    if (process.env.NODE_ENV === "production") throw new Error("RESEND_API_KEY is not set");
    console.log(`[dev] invoice ${a.invoiceNumber} for job ${a.jobNumber} would be emailed to ${a.to} (${a.pdf.length} bytes)`);
    return;
  }
  const from = process.env.EMAIL_FROM;
  if (!from) throw new Error("EMAIL_FROM is not set");
  const owed = `$${(a.balanceCents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const { error } = await new Resend(apiKey).emails.send({
    from,
    to: a.to,
    subject: `Invoice ${a.invoiceNumber} from A&A Exterior Group (job ${a.jobNumber})`,
    text: a.balanceCents > 0
      ? `Hello ${a.customerName},\n\nThank you for choosing A&A Exterior Group. Your invoice is attached. The balance due is ${owed}, due on receipt.\n\nIf you have any questions, please contact our office.`
      : `Hello ${a.customerName},\n\nThank you for choosing A&A Exterior Group. Your invoice is attached, marked paid in full.`,
    attachments: [{ filename: `invoice-${a.invoiceNumber}.pdf`, content: Buffer.from(a.pdf) }],
  });
  if (error) throw new Error(`Resend failed: ${error.message}`);
}

/** Tell the job's estimator a contract was signed and the colors are theirs to enter. Throws on failure; the caller ignores it. */
export async function sendColorsNeededEmail(a: { to: string; estimatorName: string; jobNumber: number; address: string; missing: number }): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    if (process.env.NODE_ENV === "production") throw new Error("RESEND_API_KEY is not set");
    console.log(`[dev] job ${a.jobNumber} signed: ${a.estimatorName} would be told to enter colors (${a.missing} lines) at ${a.to}`);
    return;
  }
  const from = process.env.EMAIL_FROM;
  if (!from) throw new Error("EMAIL_FROM is not set");
  const { error } = await new Resend(apiKey).emails.send({
    from,
    to: a.to,
    subject: `Job ${a.jobNumber} is signed: enter the colors`,
    text: `Hello ${a.estimatorName},\n\nThe contract for job ${a.jobNumber} (${a.address}) was just signed.${a.missing > 0 ? ` ${a.missing} material lines still need a color.` : ""} Please open the job's production page, enter the colors, review the work order and issue it.`,
  });
  if (error) throw new Error(`Resend failed: ${error.message}`);
}

/** Send the magic-link email. With no RESEND_API_KEY (local dev) the link is logged instead. */
export async function sendLoginLink(to: string, link: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    if (process.env.NODE_ENV === "production") throw new Error("RESEND_API_KEY is not set");
    console.log(`[dev] sign-in link for ${to}: ${link}`);
    return;
  }
  const from = process.env.EMAIL_FROM;
  if (!from) throw new Error("EMAIL_FROM is not set");
  const { error } = await new Resend(apiKey).emails.send({
    from,
    to,
    subject: "Your A&A CRM sign-in link",
    text: `Use this link to sign in. It works once and expires in 15 minutes:\n\n${link}\n\nIf you didn't ask for this, ignore this email.`,
  });
  if (error) throw new Error(`Resend failed: ${error.message}`);
}

/** Welcome email for a new user: where to sign in and the two ways to do it. No sign-in token is in it. */
export function inviteEmailText(name: string, loginUrl: string): string {
  return [
    `Hello ${name},`,
    "",
    "You've been added to the A&A CRM. To sign in, open:",
    "",
    loginUrl,
    "",
    "Then either:",
    "  1. Click \"Sign in with Google\" and choose your A&A work account, or",
    "  2. Enter your work email and click \"Email me a sign-in link\". The link works once and expires in 15 minutes.",
    "",
    "There is no password. If you were not expecting this, ignore this email.",
  ].join("\n");
}

/** Send the welcome email. With no RESEND_API_KEY (local dev) it is logged instead; in production a missing key is an error. */
export async function sendInviteEmail(a: { to: string; name: string; loginUrl: string }): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    if (process.env.NODE_ENV === "production") throw new Error("RESEND_API_KEY is not set");
    console.log(`[dev] invite for ${a.to}: ${a.loginUrl}`);
    return;
  }
  const from = process.env.EMAIL_FROM;
  if (!from) throw new Error("EMAIL_FROM is not set");
  const { error } = await new Resend(apiKey).emails.send({ from, to: a.to, subject: "Welcome to the A&A CRM", text: inviteEmailText(a.name, a.loginUrl) });
  if (error) throw new Error(`Resend failed: ${error.message}`);
}

/** Parse ALERT_EMAILS ("a@x.com, b@y.com") into a clean list. Anything that isn't shaped like an address is dropped. */
export function parseAlertEmails(raw: string | undefined): string[] {
  return (raw ?? "").split(/[,;\s]+/).map((s) => s.trim()).filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s));
}

/**
 * Tell the people in ALERT_EMAILS that a scheduled job failed. Throws on failure; the caller logs it and still exits non-zero.
 * Returns false (without sending) when there is nobody to tell or email is not configured.
 */
export async function sendCronFailureAlert(a: { job: string; reason: string; outputTail: string; at: Date }): Promise<boolean> {
  const to = parseAlertEmails(process.env.ALERT_EMAILS);
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!to.length || !apiKey || !from) return false;
  const { error } = await new Resend(apiKey).emails.send({
    from,
    to,
    subject: `[A&A CRM] Scheduled job failed: ${a.job}`,
    text: `The scheduled job "${a.job}" failed at ${a.at.toISOString()}.\n\n${a.reason}\n\nLast lines of output:\n${a.outputTail || "(none)"}\n\nSee the service's logs in Railway for the full output. Search for: cron.failed`,
  });
  if (error) throw new Error(`Resend failed: ${error.message}`);
  return true;
}
