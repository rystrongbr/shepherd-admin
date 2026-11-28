import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { createServer } from "node:http";
import jwt from "jsonwebtoken";
import { CONSENT_VERSION } from "./config";

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "daily-email-integration-test-only-secret";
process.env.OPENAI_API_KEY = "test-only-never-used";
process.env.DAILY_EMAIL_SIGNUP_ENABLED = "true";
process.env.EMAIL_DRY_RUN = "true";
delete process.env.SENDGRID_API_KEY;

test("actual routing: public signup/unsubscribe bypass the /api gate; admin routes are owner-only; no app account created", async () => {
  const { registerRoutes } = await import("../routes");
  const { sqlite, storage } = await import("../storage");
  const app = express();
  app.use((req, _res, next) => { req.url = req.url.replace(/^\/api\/v1(\/|$)/, "/api$1"); next(); });
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  const server = createServer(app);
  await registerRoutes(server, app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const token = (kind: string, role?: string) => jwt.sign(
    { kind, role, id: 999, email: "qa@example.com" }, process.env.JWT_SECRET!, { expiresIn: "5m" },
  );
  try {
    const response = await fetch(`${base}/api/daily-email/subscribe`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: "https://start.myshepherdapp.church" },
      body: JSON.stringify({ email: "daily-only@example.com", consent: true, consentVersion: CONSENT_VERSION }),
    });
    assert.equal(response.status, 200);
    assert.equal(storage.getUserByEmail("daily-only@example.com"), undefined);
    // Dry run: nothing sent, nothing recorded as sent.
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM daily_email_sends WHERE status = 'sent'").get() as { n: number }).n, 0);
    // Separate table from the launch waitlist.
    const waitlist = sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'launch_waitlist'").get();
    if (waitlist) assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM launch_waitlist").get() as { n: number }).n, 0);

    for (const route of ["/api/daily-email/subscribers", "/api/v1/daily-email/subscribers", "/api/daily-email/export", "/api/daily-email/preview/2026-12-01"]) {
      assert.equal((await fetch(base + route)).status, 401, route);
      assert.equal((await fetch(base + route, { headers: { Authorization: `Bearer ${token("user")}` } })).status, 401, route);
      assert.equal((await fetch(base + route, { headers: { Authorization: `Bearer ${token("admin", "admin")}` } })).status, 403, route);
      const owner = await fetch(base + route, { headers: { Authorization: `Bearer ${token("admin", "owner")}` } });
      assert.equal(owner.status, 200, route);
    }
    const csv = await (await fetch(`${base}/api/daily-email/export`, { headers: { Authorization: `Bearer ${token("admin", "owner")}` } })).text();
    assert.ok(csv.includes("daily-only@example.com"));

    const { t } = sqlite.prepare("SELECT unsubscribe_token AS t FROM daily_email_subscribers").get() as { t: string };
    assert.equal((await fetch(`${base}/daily-email/unsubscribe?token=${t}`)).status, 200);
    const done = await fetch(`${base}/daily-email/unsubscribe?token=${t}`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click",
    });
    assert.equal(done.status, 200);
    assert.equal((sqlite.prepare("SELECT status FROM daily_email_subscribers").get() as { status: string }).status, "unsubscribed");
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    sqlite.close();
  }
});
