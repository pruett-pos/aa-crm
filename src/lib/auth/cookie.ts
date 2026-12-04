// The one definition of the session cookie's flags (used by the email-link and Google sign-in routes).
export const SESSION_COOKIE_NAME = "aa_session";

export function sessionCookieOptions(expiresAt: Date, env: Record<string, string | undefined> = process.env) {
  return { httpOnly: true, secure: env.NODE_ENV === "production", sameSite: "lax" as const, path: "/", expires: expiresAt };
}
