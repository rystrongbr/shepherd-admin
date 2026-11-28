import express, { type Express, type Request, type RequestHandler, type Response } from "express";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";
import type { Content } from "./content";
import type { DailyEmailStore } from "./store";
import { exportCsv, isTokenFormat } from "./store";
import type { Sender } from "./email";
import { sendWelcome } from "./job";
import {
  CONSENT_VERSION, PRIVACY_URL, SIGNUP_ORIGINS, SUBSCRIBE_PATH, UNSUBSCRIBE_PATH,
  isSendEnabled, isSignupEnabled, unsubscribeUrl,
} from "./config";
import { renderDaily, renderPreviewPage } from "./render";

export type DailyEmailDeps = {
  store: DailyEmailStore;
  content: Content;
  ownerGuard: RequestHandler;
  send: Sender;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
};

const shortText = (max: number) => z.string().trim().max(max)
  .refine(value => !/[\x00-\x1f\x7f]/.test(value)).default("");
const attribution = z.string().max(100).regex(/^[a-zA-Z0-9_. -]*$/).default("");
const schema = z.object({
  email: z.string().trim().toLowerCase().max(254).email(),
  firstName: shortText(80),
  consent: z.literal(true),
  consentVersion: z.literal(CONSENT_VERSION),
  website: z.string().max(300).default(""),
  source: attribution, medium: attribution, campaign: attribution, content: attribution,
}).strict();
// Identical for new, existing, reactivated and honeypot submissions (no enumeration).
const accepted = { ok: true };

const ip = (req: Request) => ipKeyGenerator(req.ip || req.socket.remoteAddress || "unknown");
const esc = (value: string) => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

function page(title: string, body: string) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} · My Shepherd</title></head>
<body style="margin:0;background:#f6f0e2;font-family:Arial,Helvetica,sans-serif;font-size:20px;line-height:1.6;color:#1f1a14;">
<main style="max-width:560px;margin:40px auto;padding:32px 24px;background:#fff;border-radius:8px;">
<h1 style="font-family:Georgia,serif;font-size:28px;line-height:1.3;margin:0 0 16px;">${esc(title)}</h1>
${body}
<p style="font-size:16px;color:#4a4036;margin-top:32px;"><a href="${PRIVACY_URL}" style="color:#6b3d12;">Privacy</a></p>
</main></body></html>`;
}

/** Path the global CORS middleware in server/index.ts must leave to this module. */
export const DAILY_EMAIL_CORS_PATHS = [SUBSCRIBE_PATH];

export function registerDailyEmail(app: Express, deps: DailyEmailDeps) {
  const env = deps.env ?? process.env;
  const allowedOrigins = new Set(SIGNUP_ORIGINS);
  if (env.NODE_ENV !== "production") ["http://localhost:3000", "http://localhost:5173", "http://localhost:8788"].forEach(o => allowedOrigins.add(o));

  // ─── Public signup ───────────────────────────────────────────────────────
  const cors: RequestHandler = (req, res, next) => {
    const origin = req.header("origin");
    res.append("Vary", "Origin");
    if (origin && !allowedOrigins.has(origin)) return res.status(403).json({ error: "Origin is not allowed" });
    if (origin) res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Access-Control-Max-Age", "600");
    res.set("Cache-Control", "no-store");
    if (req.method === "OPTIONS") return res.status(204).end();
    next();
  };
  const perIp = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 10, keyGenerator: ip,
    standardHeaders: "draft-7", legacyHeaders: false,
    message: { error: "Too many attempts. Please try again in 15 minutes." },
  });
  const globalLimit = rateLimit({
    windowMs: 60 * 60 * 1000, limit: 500,
    keyGenerator: () => "daily-email-signup", standardHeaders: false, legacyHeaders: false,
    message: { error: "Signups are busy right now. Please try again later." },
  });
  app.options(SUBSCRIBE_PATH, cors);
  app.post(SUBSCRIBE_PATH, cors, perIp, globalLimit, async (req, res) => {
    if (!isSignupEnabled(env)) {
      return res.status(503).json({ error: "Daily verse signups aren't open yet. Please check back soon." });
    }
    if (!req.is("application/json")) return res.status(415).json({ error: "JSON required." });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Please check your email address and tick the box to agree." });
    if (parsed.data.website) return res.json(accepted); // Honeypot: never store or email.
    const { email, firstName, source, medium, campaign, content } = parsed.data;
    let created: ReturnType<DailyEmailStore["subscribe"]>;
    try {
      created = deps.store.subscribe({ email, firstName, source, medium, campaign, content }, deps.now?.());
    } catch {
      return res.status(503).json({ error: "We couldn't save your signup. Please try again shortly." });
    }
    if (created) {
      try { await sendWelcome(deps, created.id); }
      catch { /* Saved signup survives email failure. No PII/error payload logging. */ }
    }
    return res.json(accepted);
  });

  // ─── Unsubscribe (always available, even with signups/sends disabled) ────
  const unsubscribeLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 60, keyGenerator: ip,
    standardHeaders: "draft-7", legacyHeaders: false,
  });
  const noStore: RequestHandler = (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    res.set("X-Robots-Tag", "noindex");
    res.set("Referrer-Policy", "no-referrer");
    next();
  };
  const invalid = (res: Response) => res.status(400).type("html").send(page("This link is incomplete",
    `<p>We couldn't read this unsubscribe link. Please use the link from your most recent email, or reply to it and we'll unsubscribe you.</p>`));
  // GET never changes anything (link scanners prefetch GETs); it shows a confirm button.
  app.get(UNSUBSCRIBE_PATH, unsubscribeLimiter, noStore, (req, res) => {
    const token = req.query.token;
    if (!isTokenFormat(token)) return invalid(res);
    return res.type("html").send(page("Unsubscribe from the daily verse email?",
      `<p>You'll stop receiving the My Shepherd daily verse email at this address.</p>
<form method="post" action="${UNSUBSCRIBE_PATH}?token=${esc(token)}">
<button type="submit" style="font-size:20px;padding:14px 26px;background:#6b3d12;color:#fff;border:0;border-radius:6px;cursor:pointer;">Unsubscribe</button>
</form>`));
  });
  // Handles both the confirm-page form and RFC 8058 one-click POSTs
  // (body "List-Unsubscribe=One-Click"); the token in the URL is what matters.
  app.post(UNSUBSCRIBE_PATH, unsubscribeLimiter, noStore, (req, res) => {
    const token = req.query.token;
    if (!isTokenFormat(token)) return invalid(res);
    try { deps.store.unsubscribe(token, deps.now?.()); }
    catch {
      return res.status(503).type("html").send(page("Please try again",
        `<p>Something went wrong. Please try again, or reply to any daily email and we'll unsubscribe you.</p>`));
    }
    // Same page whether or not the token matched (no enumeration).
    return res.type("html").send(page("You're unsubscribed",
      `<p>You won't receive the My Shepherd daily verse email anymore. Thank you for spending these mornings with us.</p>`));
  });

  // ─── Owner-only admin ────────────────────────────────────────────────────
  const admin = express.Router();
  admin.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  admin.get("/subscribers", deps.ownerGuard, (_req, res) => {
    try {
      return res.json({ ...deps.store.counts(), signupEnabled: isSignupEnabled(env), sendEnabled: isSendEnabled(env) });
    } catch { return res.status(503).json({ error: "Daily email unavailable." }); }
  });
  admin.get("/export", deps.ownerGuard, (_req, res) => {
    try {
      res.type("text/csv").attachment("my-shepherd-daily-verse-subscribers.csv");
      return res.send(exportCsv(deps.store.exportActive()));
    } catch { return res.status(503).json({ error: "Export unavailable." }); }
  });
  admin.get("/entries", deps.ownerGuard, (_req, res) => res.json({
    entries: deps.content.entries.map(e => ({ date: e.date, day: e.day, subject: e.subject, verseRef: e.verseRef, approved: e.approved })),
  }));
  admin.get("/preview/:date", deps.ownerGuard, (req, res) => {
    const date = String(req.params.date);
    const entry = /^\d{4}-\d{2}-\d{2}$/.test(date) ? deps.content.entry(date) : null;
    if (!entry) return res.status(404).json({ error: "No entry for that date." });
    // Sample link only; previews are never sent.
    const rendered = renderDaily(entry, unsubscribeUrl("PREVIEW_TOKEN_NOT_REAL_000000000000000000"));
    if (req.query.format === "text") return res.type("text/plain").send(`Subject: ${rendered.subject}\n\n${rendered.text}`);
    return res.type("html").send(renderPreviewPage(entry, rendered));
  });
  // Registered before the /api gate; every private route requires ownerGuard.
  app.use("/api/daily-email", admin);
}
