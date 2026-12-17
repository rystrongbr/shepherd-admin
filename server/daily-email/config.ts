/**
 * Daily verse email — constants and env-driven settings.
 *
 * Kept separate from the launch waitlist and the church email module. Env is
 * read at call time (not import time) so a Railway variable flip takes effect
 * on the next request / scheduler tick without a redeploy.
 */

export const CONSENT_VERSION = "daily-verse-email-2026-11-28";
export const SENDGRID_CATEGORY = "daily-verse-email";
export const TIMEZONE = "America/Chicago";
/** 06:00 America/Chicago, then catch-up ticks every 15 min until 11:45 (restart safety). */
export const SEND_CRON_SCHEDULE = "*/15 6-11 * * *";

/** Fixed first-party origin for links in emails (never derived from a Host header). */
export const PUBLIC_ORIGIN = "https://app.myshepherdapp.church";
export const UNSUBSCRIBE_PATH = "/daily-email/unsubscribe";
export const SUBSCRIBE_PATH = "/api/daily-email/subscribe";
/** Policy of record: my-shepherd-app/privacy.html, served at app.myshepherdapp.church/privacy
 * (myshepherdapp.church/privacy 302s there). */
export const PRIVACY_URL = "https://myshepherdapp.church/privacy";
export const FOOTER_ADDRESS = "Bar Above LLC | 506 Lakeland Circle, Point Venture, TX 78645";
export const REPLY_TO = "ryan@myshepherdapp.church";

/** Browser origins allowed to POST the public signup form. */
export const SIGNUP_ORIGINS: ReadonlySet<string> = new Set([
  "https://start.myshepherdapp.church",
  "https://myshepherdapp.church",
  "https://www.myshepherdapp.church",
]);

export function fromAddress(env: NodeJS.ProcessEnv = process.env) {
  return {
    email: env.DAILY_EMAIL_FROM || "ryan@myshepherdapp.church",
    name: env.DAILY_EMAIL_FROM_NAME || "Ryan at My Shepherd",
  };
}

export const isSignupEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DAILY_EMAIL_SIGNUP_ENABLED === "true";
export const isSendEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DAILY_EMAIL_SEND_ENABLED === "true";

export function unsubscribeUrl(token: string) {
  return `${PUBLIC_ORIGIN}${UNSUBSCRIBE_PATH}?token=${token}`;
}

/** YYYY-MM-DD for the given instant in America/Chicago. */
export function chicagoDate(now: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}
