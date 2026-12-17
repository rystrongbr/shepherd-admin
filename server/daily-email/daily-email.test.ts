import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import Database from "better-sqlite3";
import { createDailyEmailStore, csvCell } from "./store";
import { registerDailyEmail } from "./routes";
import { buildContent, type Entry } from "./content";
import { runDailySend } from "./job";
import type { Outgoing, SendOutcome } from "./email";
import { listUnsubscribeHeaders } from "./email";
import { CONSENT_VERSION, FOOTER_ADDRESS, PRIVACY_URL, chicagoDate } from "./config";
import { firstEmailPhrase, renderDaily } from "./render";

// 2026-12-03 13:00 UTC = 07:00 America/Chicago on Dec 3.
const DEC3 = new Date("2026-12-03T13:00:00.000Z");
const entry = (day: number, approved: boolean, extra: Partial<Entry> = {}): Entry => ({
  date: `2026-12-${String(day).padStart(2, "0")}`, day,
  subject: `Day ${day} subject`, preheader: `Day ${day} preheader`,
  verseRef: "Luke 2:11", verseText: "For unto you is born this day in the city of David a Saviour, which is Christ the Lord.",
  reflection: "Good news <b>for</b> you & me.", question: `Question ${day}?`,
  ctaLabel: "Ask My Shepherd this question",
  ctaUrl: `https://app.myshepherdapp.church/get?src=daily_email&campaign=advent_d${String(day).padStart(2, "0")}`,
  approved, ...extra,
});
const defaultEntries = [entry(1, true), entry(2, true), entry(3, true), entry(4, false), entry(5, true, { ctaLabel: null, ctaUrl: null })];
const input = {
  email: "friend@example.com", firstName: "Ruth", consent: true, consentVersion: CONSENT_VERSION, website: "",
  source: "start_page", medium: "web", campaign: "advent_2026", content: "hero",
};
const START = "https://start.myshepherdapp.church";

type Opts = { env?: NodeJS.ProcessEnv; entries?: Entry[]; outcome?: SendOutcome; now?: Date };
async function fixture(opts: Opts = {}) {
  const env = opts.env ?? { DAILY_EMAIL_SIGNUP_ENABLED: "true", DAILY_EMAIL_SEND_ENABLED: "true", NODE_ENV: "production" };
  const db = new Database(":memory:");
  const store = createDailyEmailStore(db);
  const content = buildContent(opts.entries ?? defaultEntries);
  const sent: Outgoing[] = [];
  const clock = { now: opts.now ?? DEC3 };
  const outcome = { value: opts.outcome ?? ("sent" as SendOutcome) };
  const send = async (message: Outgoing) => { sent.push(message); return outcome.value; };
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  registerDailyEmail(app, {
    store, content, env, send, now: () => clock.now,
    ownerGuard: (req, res, next) => req.header("authorization") === "owner-test-only" ? next() : res.sendStatus(401),
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    db, store, content, sent, base, env, clock, outcome, send,
    subscribe: (body: unknown, headers: Record<string, string> = { Origin: START }) => fetch(`${base}/api/daily-email/subscribe`, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
    }),
    job: (extra: Partial<Parameters<typeof runDailySend>[0]> = {}) =>
      runDailySend({ store, content, send, env, now: () => clock.now, batchPauseMs: 0, ...extra }),
    token: () => new URL(sent[sent.length - 1].unsubscribeUrl).searchParams.get("token")!,
    close: async () => { await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }); db.close(); },
  };
}
const addSubscribers = (store: ReturnType<typeof createDailyEmailStore>, n: number, at = new Date("2026-11-30T12:00:00Z")) => {
  for (let i = 0; i < n; i++) store.subscribe({ email: `s${i}@example.com`, firstName: "", source: "", medium: "", campaign: "", content: "" }, at);
};

test("chicagoDate uses America/Chicago, not UTC", () => {
  assert.equal(chicagoDate(new Date("2026-12-03T05:59:00Z")), "2026-12-02"); // 23:59 CST Dec 2
  assert.equal(chicagoDate(new Date("2026-12-03T06:00:00Z")), "2026-12-03");
  assert.equal(chicagoDate(new Date("2026-12-03T12:00:00Z")), "2026-12-03"); // 06:00 CST
});

test("signup stores consent + attribution, normalizes email, generic response, late joiner gets today's entry", async () => {
  const f = await fixture();
  try {
    const response = await f.subscribe({ ...input, email: " FRIEND@Example.com " });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(response.headers.get("access-control-allow-origin"), START);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const rows = f.store.exportActive();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].email, "friend@example.com");
    assert.equal(rows[0].consentVersion, CONSENT_VERSION);
    assert.equal(rows[0].source, "start_page");
    assert.equal(rows[0].campaign, "advent_2026");
    // Welcome == today's (Dec 3) approved entry, marked so the job skips them.
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].kind, "welcome");
    assert.equal(f.sent[0].to, "friend@example.com");
    assert.equal(f.sent[0].rendered.subject, "Day 3 subject");
    assert.ok(f.sent[0].rendered.html.includes("Today&#39;s verse"));
    assert.ok(f.sent[0].rendered.html.includes("Welcome, Ruth."));
    assert.deepEqual(f.store.sendRow(rows[0].id, "2026-12-03"), { kind: "welcome", status: "sent", attempts: 1 });
    const result = await f.job();
    assert.equal(result.status, "done");
    assert.equal(result.sent, 0);
    assert.equal(f.sent.length, 1);
    // Duplicate signup: same response, no second email, no metadata change.
    const again = await f.subscribe({ ...input, firstName: "Changed", source: "other" });
    assert.deepEqual(await again.json(), { ok: true });
    assert.equal(f.sent.length, 1);
    assert.equal(f.store.exportActive()[0].firstName, "Ruth");
  } finally { await f.close(); }
});

test("welcome without an approved entry today says when the first email arrives and blocks today", async () => {
  const f = await fixture({ now: new Date("2026-12-04T15:00:00Z") }); // Dec 4 is unapproved
  try {
    await f.subscribe(input);
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].rendered.subject, "Welcome to your daily verse email");
    assert.ok(f.sent[0].rendered.text.includes("tomorrow morning"));
    const id = f.store.exportActive()[0].id;
    assert.equal(f.store.sendRow(id, "2026-12-04")?.status, "skipped");
    assert.equal((await f.job()).status, "no_entry");
    assert.equal(f.sent.length, 1);
  } finally { await f.close(); }
  assert.equal(firstEmailPhrase("2026-11-28", "2026-12-01"), "on the morning of Tuesday, December 1");
  assert.equal(firstEmailPhrase("2026-11-30", "2026-12-01"), "tomorrow morning");
  assert.equal(firstEmailPhrase("2026-12-26", null), "when our next series begins");
});

test("validation: requires email + current consent, rejects unexpected/hostile fields", async () => {
  const f = await fixture();
  try {
    for (const body of [
      { ...input, email: "bad" }, { ...input, email: undefined }, { ...input, consent: false },
      { ...input, consent: "true" }, { ...input, consentVersion: "old" }, { ...input, consentVersion: undefined },
      { ...input, firstName: "a".repeat(81) }, { ...input, firstName: "A\nB" },
      { ...input, source: "<script>" }, { ...input, password: "nope" },
    ]) assert.equal((await f.subscribe(body)).status, 400, JSON.stringify(body));
    assert.equal(f.store.counts().total, 0);
  } finally { await f.close(); }
});

test("JSON only; honeypot returns the same success without storing or emailing", async () => {
  const f = await fixture();
  try {
    const form = await fetch(`${f.base}/api/daily-email/subscribe`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: START }, body: "email=a@example.com",
    });
    assert.equal(form.status, 415);
    const bot = await f.subscribe({ ...input, website: "bot.example" });
    assert.equal(bot.status, 200);
    assert.deepEqual(await bot.json(), { ok: true });
    assert.equal(f.store.counts().total, 0);
    assert.equal(f.sent.length, 0);
    assert.equal((await f.subscribe({ email: "minimal@example.com", consent: true, consentVersion: CONSENT_VERSION })).status, 200);
    assert.equal(f.store.counts().active, 1);
  } finally { await f.close(); }
});

test("CORS: only the marketing origins, with OPTIONS preflight; server-to-server (no Origin) allowed", async () => {
  const f = await fixture();
  try {
    for (const origin of ["https://start.myshepherdapp.church", "https://myshepherdapp.church", "https://www.myshepherdapp.church"]) {
      const pre = await fetch(`${f.base}/api/daily-email/subscribe`, {
        method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
      });
      assert.equal(pre.status, 204, origin);
      assert.equal(pre.headers.get("access-control-allow-origin"), origin);
      assert.match(pre.headers.get("access-control-allow-methods") ?? "", /POST/);
      assert.match(pre.headers.get("access-control-allow-headers") ?? "", /Content-Type/i);
      assert.equal(pre.headers.get("access-control-allow-credentials"), null);
    }
    for (const origin of ["https://evil.example", "http://start.myshepherdapp.church", "https://app.myshepherdapp.church", "http://localhost:5173"]) {
      const pre = await fetch(`${f.base}/api/daily-email/subscribe`, { method: "OPTIONS", headers: { Origin: origin } });
      assert.equal(pre.status, 403, origin);
      assert.equal(pre.headers.get("access-control-allow-origin"), null);
      assert.equal((await f.subscribe(input, { Origin: origin })).status, 403);
    }
    assert.equal(f.store.counts().total, 0);
    assert.equal((await f.subscribe(input, {})).status, 200);
  } finally { await f.close(); }
});

test("gates: signup disabled -> 503 and DB untouched; send disabled -> job does nothing", async () => {
  const f = await fixture({ env: { DAILY_EMAIL_SEND_ENABLED: "true" } });
  try {
    const response = await f.subscribe(input);
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /check back soon/);
    assert.equal(f.store.counts().total, 0);
  } finally { await f.close(); }
  const g = await fixture({ env: { DAILY_EMAIL_SIGNUP_ENABLED: "true" } });
  try {
    addSubscribers(g.store, 3);
    assert.equal((await g.job()).status, "disabled");
    assert.equal(g.sent.length, 0);
    g.env.DAILY_EMAIL_SEND_ENABLED = "true";
    assert.equal((await g.job()).sent, 3);
  } finally { await g.close(); }
});

test("daily job: sends today's approved entry once per subscriber; double run and concurrent runs are no-ops", async () => {
  const f = await fixture();
  try {
    addSubscribers(f.store, 7);
    const [a, b] = await Promise.all([f.job({ batchSize: 2, holder: "instance-a" }), f.job({ batchSize: 2, holder: "instance-b" })]);
    assert.deepEqual([a.status, b.status].sort(), ["done", "locked"]);
    assert.equal(f.sent.length, 7);
    assert.equal(new Set(f.sent.map(m => m.to)).size, 7);
    assert.ok(f.sent.every(m => m.kind === "daily" && m.rendered.subject === "Day 3 subject"));
    const again = await f.job();
    assert.equal(again.sent, 0);
    assert.equal(f.sent.length, 7);
    // Even without the lock (lock expired / other process), claims prevent duplicates.
    const ids = f.store.exportActive().map(s => s.id);
    assert.ok(ids.every(id => f.store.claim(id, "2026-12-03", "daily") === false));
    // Stale lock from a crashed instance expires; a fresh lock blocks.
    assert.equal(f.store.acquireLock("daily-verse-send", "crashed", 60_000), true);
    assert.equal((await f.job()).status, "locked");
    assert.equal(f.store.acquireLock("daily-verse-send", "other", 60_000, Date.now() + 61_000), true);
    // Next day sends again, once.
    f.clock.now = new Date("2026-12-05T12:00:00Z"); // 06:00 CST Dec 5 (approved, no CTA)
    f.store.releaseLock("daily-verse-send", "other");
    assert.equal((await f.job()).sent, 7);
    assert.ok(!f.sent[f.sent.length - 1].rendered.html.includes("Ask My Shepherd"));
    assert.equal(f.sent.length, 14);
    const logged = f.db.prepare("SELECT COUNT(*) AS n FROM daily_email_sends").get() as { n: number };
    assert.equal(logged.n, 14);
  } finally { await f.close(); }
});

test("approval gate: unapproved or missing entry sends nothing", async () => {
  const f = await fixture({ now: new Date("2026-12-04T12:30:00Z") });
  try {
    addSubscribers(f.store, 2);
    assert.equal((await f.job()).status, "no_entry");
    f.clock.now = new Date("2026-12-10T12:30:00Z"); // no entry at all
    assert.equal((await f.job()).status, "no_entry");
    f.clock.now = new Date("2026-11-30T12:30:00Z");
    assert.equal((await f.job()).status, "no_entry");
    assert.equal(f.sent.length, 0);
  } finally { await f.close(); }
});

test("failures are retried by later ticks (max attempts); dry run releases claims", async () => {
  const f = await fixture({ outcome: "failed" });
  try {
    addSubscribers(f.store, 2);
    for (let i = 0; i < 5; i++) await f.job();
    assert.equal(f.sent.length, 6); // 3 attempts each, then give up
    const id = f.store.exportActive()[0].id;
    assert.deepEqual(f.store.sendRow(id, "2026-12-03"), { kind: "daily", status: "failed", attempts: 3 });
  } finally { await f.close(); }
  const d = await fixture({ outcome: "not_sent" });
  try {
    addSubscribers(d.store, 2);
    assert.equal((await d.job()).notSent, 2);
    assert.equal(d.db.prepare("SELECT COUNT(*) AS n FROM daily_email_sends").get().n, 0);
    d.outcome.value = "sent";
    assert.equal((await d.job()).sent, 2);
  } finally { await d.close(); }
});

test("unsubscribe: GET shows confirm only; POST and RFC 8058 one-click unsubscribe; never emailed again", async () => {
  const f = await fixture();
  try {
    await f.subscribe(input);
    const token = f.token();
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    const url = f.sent[0].unsubscribeUrl;
    assert.ok(url.startsWith("https://app.myshepherdapp.church/daily-email/unsubscribe?token="));
    const local = `${f.base}/daily-email/unsubscribe?token=${token}`;
    const get = await fetch(local);
    assert.equal(get.status, 200);
    assert.match(await get.text(), /<form method="post"/);
    assert.equal(f.store.counts().active, 1, "GET must not unsubscribe");
    assert.equal((await fetch(`${f.base}/daily-email/unsubscribe?token=short`)).status, 400);
    assert.equal((await fetch(`${f.base}/daily-email/unsubscribe`, { method: "POST" })).status, 400);
    // One-click POST exactly as Gmail/Yahoo send it.
    const oneClick = await fetch(local, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click",
    });
    assert.equal(oneClick.status, 200);
    assert.equal(f.store.counts().active, 0);
    assert.equal((await fetch(local, { method: "POST" })).status, 200, "idempotent");
    // Unknown (well-formed) token: same page, no enumeration.
    assert.equal((await fetch(`${f.base}/daily-email/unsubscribe?token=${"A".repeat(43)}`, { method: "POST" })).status, 200);
    // Never emailed again by the job.
    f.clock.now = new Date("2026-12-05T12:00:00Z");
    await f.job();
    assert.equal(f.sent.length, 1);
    // Re-subscribing with fresh consent reactivates, rotates the token and welcomes.
    const resub = await f.subscribe({ ...input, firstName: "" });
    assert.deepEqual(await resub.json(), { ok: true });
    assert.equal(f.store.counts().active, 1);
    assert.equal(f.sent.length, 2);
    assert.notEqual(f.token(), token);
    assert.equal(f.store.exportActive()[0].firstName, "Ruth");
    assert.equal(f.store.findByToken(token), null, "old token no longer valid");
  } finally { await f.close(); }
});

test("confirm-page form POST unsubscribes", async () => {
  const f = await fixture();
  try {
    await f.subscribe(input);
    const response = await fetch(`${f.base}/daily-email/unsubscribe?token=${f.token()}`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "",
    });
    assert.match(await response.text(), /You&#39;re unsubscribed/);
    assert.equal(f.store.counts().unsubscribed, 1);
  } finally { await f.close(); }
});

test("owner-only admin: count, CSV export, entries and preview", async () => {
  const f = await fixture();
  try {
    await f.subscribe({ ...input, firstName: "=HYPERLINK(1)" });
    for (const path of ["subscribers", "export", "entries", "preview/2026-12-04"]) {
      assert.equal((await fetch(`${f.base}/api/daily-email/${path}`)).status, 401, path);
    }
    const auth = { headers: { Authorization: "owner-test-only" } };
    const count = await fetch(`${f.base}/api/daily-email/subscribers`, auth);
    assert.deepEqual(await count.json(), { total: 1, active: 1, unsubscribed: 0, signupEnabled: true, sendEnabled: true });
    const csv = await (await fetch(`${f.base}/api/daily-email/export`, auth)).text();
    assert.ok(csv.includes("friend@example.com"));
    assert.ok(csv.includes(`"'=HYPERLINK(1)"`));
    assert.ok(!csv.includes(f.token()));
    assert.equal(csvCell(" +1"), `"' +1"`);
    const preview = await fetch(`${f.base}/api/daily-email/preview/2026-12-04`, auth);
    assert.equal(preview.status, 200);
    const html = await preview.text();
    assert.match(html, /NOT APPROVED/);
    assert.match(html, /Today&#39;s verse/);
    const text = await (await fetch(`${f.base}/api/daily-email/preview/2026-12-01?format=text`, auth)).text();
    assert.match(text, /^Subject: Day 1 subject/);
    assert.equal((await fetch(`${f.base}/api/daily-email/preview/2026-12-31`, auth)).status, 404);
    assert.equal((await fetch(`${f.base}/api/daily-email/preview/..%2F..%2Fetc`, auth)).status, 404);
    const entries = await (await fetch(`${f.base}/api/daily-email/entries`, auth)).json();
    assert.equal(entries.entries.length, 5);
  } finally { await f.close(); }
});

test("rendering: large accessible type, escaped content, footer, CTA rules, List-Unsubscribe headers", () => {
  const url = "https://app.myshepherdapp.church/daily-email/unsubscribe?token=" + "x".repeat(43);
  const r = renderDaily(entry(1, true), url);
  assert.equal(r.subject, "Day 1 subject");
  assert.ok(r.html.includes("Today&#39;s verse"));
  assert.ok(r.html.includes("Luke 2:11"));
  assert.ok(r.html.includes("Georgia"));
  assert.ok(r.html.includes("Good news &lt;b&gt;for&lt;/b&gt; you &amp; me."), "content is escaped");
  assert.ok(!r.html.includes("<b>for</b>"));
  const sizes = Array.from(r.html.matchAll(/font-size:(\d+)px/g), m => Number(m[1])).filter(n => n > 1);
  assert.ok(sizes.length > 0 && Math.min(...sizes) >= 16, "footer/labels >= 16px");
  assert.match(r.html, /font-size:19px;line-height:1.6/);
  assert.ok(r.html.includes(FOOTER_ADDRESS));
  assert.equal(FOOTER_ADDRESS, "Bar Above LLC | 506 Lakeland Circle, Point Venture, TX 78645");
  assert.ok(r.html.includes(PRIVACY_URL));
  assert.ok(r.html.includes(url));
  assert.ok(r.html.includes("advent_d01"));
  assert.ok(r.text.includes("Unsubscribe: " + url));
  assert.ok(r.text.includes("For unto you is born this day"));
  assert.ok(r.text.includes(FOOTER_ADDRESS));
  assert.ok(!r.html.includes("border-left:4px solid"), "no feedback box unless the entry asks");
  const fb = renderDaily(entry(2, true, { kicker: "A note from Ryan", feedbackAsk: "What would you change? Just hit reply." }), url);
  assert.ok(fb.html.includes("A note from Ryan"));
  assert.ok(fb.html.includes("What would you change? Just hit reply."));
  assert.ok(fb.text.includes("What would you change? Just hit reply."));
  const noCta = renderDaily(entry(5, true, { ctaLabel: null, ctaUrl: null }), url);
  assert.ok(!noCta.html.includes("Ask My Shepherd this question"));
  assert.ok(!noCta.text.includes("/get?"));
  assert.deepEqual(listUnsubscribeHeaders(url), {
    "List-Unsubscribe": `<${url}>, <mailto:ryan@myshepherdapp.church?subject=unsubscribe>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
});

test("job logs aggregate counts only, never addresses", async () => {
  const f = await fixture();
  const lines: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => { lines.push(args.join(" ")); };
  try {
    addSubscribers(f.store, 3);
    await f.job();
  } finally { console.log = original; await f.close(); }
  assert.ok(lines.some(line => /sent=3/.test(line)));
  assert.ok(lines.every(line => !line.includes("@")));
});

test("rate limit rejects repeated signups without extra emails", async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 10; i++) assert.equal((await f.subscribe(input)).status, 200);
    const limited = await f.subscribe(input);
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get("retry-after"));
    assert.equal(f.sent.length, 1);
  } finally { await f.close(); }
});
