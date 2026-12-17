import type { Entry } from "./content";
import { FOOTER_ADDRESS, PRIVACY_URL, REPLY_TO } from "./config";

/**
 * Large-type, single-column, table-based HTML (Gmail / Apple Mail / Outlook)
 * plus a plain-text part. All content is HTML-escaped; inline styles only.
 * Body copy >= 18px, high-contrast dark text on white/cream.
 */

export type Rendered = { subject: string; html: string; text: string };

const esc = (value: string) => value
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const INK = "#1f1a14";
const MUTED = "#4a4036";
const ACCENT = "#6b3d12";
const SERIF = "Georgia, 'Times New Roman', Times, serif";
const SANS = "Arial, Helvetica, sans-serif";

const WHY = "You're getting this because you signed up for the My Shepherd daily verse email.";

function shell(opts: { preheader: string; body: string; unsubscribeUrl: string; title: string }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(opts.title)}</title>
</head>
<body style="margin:0;padding:0;background:#f6f0e2;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#f6f0e2;">${esc(opts.preheader)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f6f0e2;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border-radius:8px;">
<tr><td style="padding:32px 28px;font-family:${SANS};font-size:19px;line-height:1.6;color:${INK};">
${opts.body}
</td></tr>
<tr><td style="padding:20px 28px 28px;border-top:1px solid #ddd2bd;font-family:${SANS};font-size:16px;line-height:1.6;color:${MUTED};">
<p style="margin:0 0 10px;">${esc(WHY)}</p>
<p style="margin:0 0 10px;"><a href="${esc(opts.unsubscribeUrl)}" style="color:${ACCENT};text-decoration:underline;">Unsubscribe</a> &nbsp;·&nbsp; <a href="${esc(PRIVACY_URL)}" style="color:${ACCENT};text-decoration:underline;">Privacy</a></p>
<p style="margin:0;">${esc(FOOTER_ADDRESS)}</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function ctaButton(label: string, url: string) {
  // Bulletproof button: padded table cell link works in Outlook without VML.
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 8px;">
<tr><td align="center" bgcolor="${ACCENT}" style="border-radius:6px;background:${ACCENT};">
<a href="${esc(url)}" style="display:inline-block;padding:16px 28px;font-family:${SANS};font-size:19px;font-weight:bold;line-height:1.3;color:#ffffff;text-decoration:none;border-radius:6px;">${esc(label)}</a>
</td></tr></table>`;
}

const kickerOf = (entry: Entry) => entry.kicker ?? "Today's verse";

/** A note from Ryan asking for feedback; readers answer by replying. */
function feedbackBox(note: string) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 0;">
<tr><td style="padding:18px 20px;background:#f6f0e2;border-left:4px solid ${ACCENT};border-radius:4px;font-family:${SANS};font-size:18px;line-height:1.6;color:${INK};">${esc(note)}</td></tr></table>`;
}

function entryBody(entry: Entry, intro?: string) {
  return [
    intro ? `<p style="margin:0 0 24px;font-size:19px;">${esc(intro)}</p>` : "",
    `<p style="margin:0 0 6px;font-size:16px;font-weight:bold;letter-spacing:0.06em;text-transform:uppercase;color:${ACCENT};">${esc(kickerOf(entry))}</p>`,
    `<h1 style="margin:0 0 16px;font-family:${SERIF};font-size:26px;line-height:1.3;color:${INK};">${esc(entry.verseRef)}</h1>`,
    `<p style="margin:0 0 24px;font-family:${SERIF};font-size:22px;line-height:1.6;color:${INK};">${esc(entry.verseText)}</p>`,
    `<p style="margin:0 0 24px;">${esc(entry.reflection)}</p>`,
    `<p style="margin:0;font-weight:bold;">${esc(entry.question)}</p>`,
    entry.ctaLabel && entry.ctaUrl ? ctaButton(entry.ctaLabel, entry.ctaUrl) : "",
    entry.feedbackAsk ? feedbackBox(entry.feedbackAsk) : "",
  ].join("\n");
}

function entryText(entry: Entry, intro?: string) {
  return [
    ...(intro ? [intro, ""] : []),
    kickerOf(entry),
    "",
    entry.verseRef,
    entry.verseText,
    "",
    entry.reflection,
    "",
    entry.question,
    ...(entry.ctaLabel && entry.ctaUrl ? ["", `${entry.ctaLabel}: ${entry.ctaUrl}`] : []),
    ...(entry.feedbackAsk ? ["", entry.feedbackAsk] : []),
  ].join("\n");
}

function footerText(unsubscribeUrl: string) {
  return ["", "—", WHY, `Unsubscribe: ${unsubscribeUrl}`, `Privacy: ${PRIVACY_URL}`, `Questions? Reply or write ${REPLY_TO}`, FOOTER_ADDRESS].join("\n");
}

export function renderDaily(entry: Entry, unsubscribeUrl: string): Rendered {
  return {
    subject: entry.subject,
    html: shell({ title: entry.subject, preheader: entry.preheader, unsubscribeUrl, body: entryBody(entry) }),
    text: entryText(entry) + "\n" + footerText(unsubscribeUrl),
  };
}

const greeting = (firstName: string) => firstName ? `Welcome, ${firstName}.` : "Welcome.";

/** Late joiner: today's approved entry, framed as a welcome. */
export function renderWelcomeWithEntry(entry: Entry, firstName: string, unsubscribeUrl: string): Rendered {
  const intro = `${greeting(firstName)} Thank you for joining the My Shepherd daily verse email. Here is today's verse — a new one will arrive each morning. If you ever want to share a thought or a prayer request, just reply. I read every one.`;
  return {
    subject: entry.subject,
    html: shell({ title: entry.subject, preheader: entry.preheader, unsubscribeUrl, body: entryBody(entry, intro) }),
    text: entryText(entry, intro) + "\n" + footerText(unsubscribeUrl),
  };
}

/** No approved entry today: short welcome saying when the first email arrives. */
export function renderWelcomeOnly(firstName: string, firstEmailPhrase: string, unsubscribeUrl: string): Rendered {
  const subject = "Welcome to your daily verse email";
  const lines = [
    `${greeting(firstName)} Thank you for signing up.`,
    `Each morning you'll get one verse from the King James Bible, a short reflection, and a question to carry with you through the day. Your first email arrives ${firstEmailPhrase}.`,
    "Grace and peace,",
    "Ryan at My Shepherd",
  ];
  const body = [
    `<h1 style="margin:0 0 20px;font-family:${SERIF};font-size:26px;line-height:1.3;color:${INK};">A verse and a question, each morning</h1>`,
    ...lines.map(line => `<p style="margin:0 0 18px;">${esc(line)}</p>`),
  ].join("\n");
  return {
    subject,
    html: shell({ title: subject, preheader: `Your first email arrives ${firstEmailPhrase}.`, unsubscribeUrl, body }),
    text: lines.join("\n\n") + "\n" + footerText(unsubscribeUrl),
  };
}

/** "tomorrow morning", "on Tuesday, December 1", or a neutral fallback. */
export function firstEmailPhrase(today: string, nextDate: string | null): string {
  if (!nextDate) return "when our next series begins";
  const t = new Date(`${today}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  if (t.toISOString().slice(0, 10) === nextDate) return "tomorrow morning";
  const label = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" })
    .format(new Date(`${nextDate}T12:00:00Z`));
  return `on the morning of ${label}`;
}

/** Owner-only preview page around an entry (not sent). */
export function renderPreviewPage(entry: Entry, rendered: Rendered) {
  const banner = entry.approved
    ? `<p style="margin:0;padding:10px 16px;background:#dff2e1;font:16px Arial,sans-serif;color:#13361a;">APPROVED — this entry will send on ${esc(entry.date)} at 6:00 AM Central.</p>`
    : `<p style="margin:0;padding:10px 16px;background:#fde8d8;font:16px Arial,sans-serif;color:#5a2408;">NOT APPROVED — this entry will not send. Set "approved": true in content/daily-verses.json to send it.</p>`;
  const meta = `<p style="margin:0;padding:10px 16px;background:#fff;font:15px Arial,sans-serif;color:#333;">Subject: <strong>${esc(rendered.subject)}</strong> · Preheader: ${esc(entry.preheader)}</p>`;
  return rendered.html.replace(/<body([^>]*)>/, `<body$1>${banner}${meta}`);
}
