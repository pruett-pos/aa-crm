import { en } from "@/i18n/en.ts";
import { LoginForm } from "./login-form.tsx";

// Sign-in. Google is offered only when its keys are set; the emailed link always works.
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = { google_failed: en.login.googleFailed, google_denied: en.login.googleDenied, google_unavailable: en.login.googleUnavailable };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const googleEnabled = Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() && process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim());
  return <LoginForm googleEnabled={googleEnabled} error={error ? ERRORS[error] ?? null : null} />;
}
