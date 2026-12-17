import type Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { CONSENT_VERSION } from "./config";

export type Signup = {
  email: string; firstName: string;
  source: string; medium: string; campaign: string; content: string;
};
export type Subscriber = Signup & {
  id: number; createdAt: string; consentVersion: string; consentedAt: string;
  status: "active" | "unsubscribed";
};
export type Recipient = { id: number; email: string; firstName: string; token: string };
export type SendKind = "welcome" | "daily";
export type SendStatus = "sending" | "sent" | "failed" | "skipped";

/** Failed daily sends are retried by later catch-up ticks up to this many attempts. */
export const MAX_ATTEMPTS = 3;
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;
export const isTokenFormat = (token: unknown): token is string => typeof token === "string" && TOKEN_FORMAT.test(token);
const newToken = () => randomBytes(32).toString("base64url"); // 256-bit, 43 chars

const columns = `id, email, first_name AS firstName, source, medium, campaign, content,
  created_at AS createdAt, consent_version AS consentVersion, consented_at AS consentedAt, status`;

/**
 * Separate additive tables only. Never reads or writes app users, the launch
 * waitlist, church members or the church email automation tables.
 *
 * Unsubscribe tokens are stored (not hashed, unlike the one-shot waitlist
 * token) because every daily email must carry the subscriber's link. They are
 * 256-bit random values that only grant "unsubscribe this address".
 */
export function createDailyEmailStore(db: Database.Database) {
  let ready = false;
  function init() {
    if (ready) return;
    db.exec(`CREATE TABLE IF NOT EXISTS daily_email_subscribers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      first_name TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '', medium TEXT NOT NULL DEFAULT '',
      campaign TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, consent_version TEXT NOT NULL, consented_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      unsubscribe_token TEXT NOT NULL UNIQUE,
      unsubscribed_at TEXT, reactivated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS daily_email_subscribers_status ON daily_email_subscribers(status, id);
    CREATE TABLE IF NOT EXISTS daily_email_sends (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subscriber_id INTEGER NOT NULL REFERENCES daily_email_subscribers(id),
      entry_date TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 1,
      claimed_at TEXT NOT NULL,
      sent_at TEXT,
      UNIQUE (subscriber_id, entry_date)
    );
    CREATE INDEX IF NOT EXISTS daily_email_sends_date ON daily_email_sends(entry_date, status);
    CREATE TABLE IF NOT EXISTS daily_email_locks (
      name TEXT PRIMARY KEY, holder TEXT NOT NULL, expires_at INTEGER NOT NULL
    );`);
    ready = true;
  }

  return {
    init,
    /**
     * New address -> created. Unsubscribed address -> reactivated with the
     * fresh consent from this request and a new token. Already active -> null
     * (no metadata change, no email).
     */
    subscribe(input: Signup, now = new Date()): { id: number; token: string; reactivated: boolean } | null {
      init();
      const at = now.toISOString();
      return db.transaction(() => {
        const token = newToken();
        const inserted = db.prepare(`INSERT INTO daily_email_subscribers
          (email, first_name, source, medium, campaign, content, created_at,
           consent_version, consented_at, unsubscribe_token)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING`).run(
          input.email, input.firstName, input.source, input.medium, input.campaign, input.content,
          at, CONSENT_VERSION, at, token,
        );
        if (inserted.changes) return { id: Number(inserted.lastInsertRowid), token, reactivated: false };
        const reactivated = db.prepare(`UPDATE daily_email_subscribers SET status = 'active',
            consent_version = ?, consented_at = ?, reactivated_at = ?, unsubscribed_at = NULL,
            unsubscribe_token = ?, first_name = CASE WHEN ? <> '' THEN ? ELSE first_name END
          WHERE email = ? AND status = 'unsubscribed'
          RETURNING id`).get(CONSENT_VERSION, at, at, token, input.firstName, input.firstName, input.email) as { id: number } | undefined;
        return reactivated ? { id: reactivated.id, token, reactivated: true } : null;
      }).immediate();
    },
    findByToken(token: string): { id: number; status: Subscriber["status"] } | null {
      init();
      return (db.prepare(`SELECT id, status FROM daily_email_subscribers WHERE unsubscribe_token = ?`)
        .get(token) as { id: number; status: Subscriber["status"] } | undefined) ?? null;
    },
    /** Returns true when the token matched a subscriber (already unsubscribed counts). */
    unsubscribe(token: string, now = new Date()): boolean {
      init();
      const found = db.prepare(`UPDATE daily_email_subscribers SET status = 'unsubscribed',
        unsubscribed_at = COALESCE(unsubscribed_at, ?) WHERE unsubscribe_token = ?`).run(now.toISOString(), token);
      return found.changes > 0;
    },
    recipient(id: number): Recipient | null {
      init();
      return (db.prepare(`SELECT id, email, first_name AS firstName, unsubscribe_token AS token
        FROM daily_email_subscribers WHERE id = ? AND status = 'active'`).get(id) as Recipient | undefined) ?? null;
    },
    /** Active subscribers after `afterId` that still need `date` (unsent or retryable failure). */
    pendingRecipients(date: string, afterId: number, limit: number): Recipient[] {
      init();
      return db.prepare(`SELECT s.id, s.email, s.first_name AS firstName, s.unsubscribe_token AS token
        FROM daily_email_subscribers s
        LEFT JOIN daily_email_sends l ON l.subscriber_id = s.id AND l.entry_date = ?
        WHERE s.status = 'active' AND s.id > ?
          AND (l.id IS NULL OR (l.status = 'failed' AND l.attempts < ${MAX_ATTEMPTS}))
        ORDER BY s.id LIMIT ?`).all(date, afterId, limit) as Recipient[];
    },
    /**
     * Atomically claim (subscriber, date). Exactly one caller wins across
     * processes thanks to UNIQUE(subscriber_id, entry_date); a failed row with
     * attempts left may be re-claimed. Never claims for inactive subscribers.
     */
    claim(subscriberId: number, date: string, kind: SendKind, now = new Date(), status: SendStatus = "sending"): boolean {
      init();
      const at = now.toISOString();
      return db.transaction(() => {
        const active = db.prepare(`SELECT 1 FROM daily_email_subscribers WHERE id = ? AND status = 'active'`).get(subscriberId);
        if (!active) return false;
        const inserted = db.prepare(`INSERT INTO daily_email_sends (subscriber_id, entry_date, kind, status, claimed_at)
          VALUES (?, ?, ?, ?, ?) ON CONFLICT(subscriber_id, entry_date) DO NOTHING`).run(subscriberId, date, kind, status, at);
        if (inserted.changes) return true;
        if (status !== "sending") return false;
        const retried = db.prepare(`UPDATE daily_email_sends SET status = 'sending', kind = ?, attempts = attempts + 1, claimed_at = ?
          WHERE subscriber_id = ? AND entry_date = ? AND status = 'failed' AND attempts < ${MAX_ATTEMPTS}`)
          .run(kind, at, subscriberId, date);
        return retried.changes > 0;
      }).immediate();
    },
    finish(subscriberId: number, date: string, outcome: "sent" | "failed", now = new Date()) {
      init();
      db.prepare(`UPDATE daily_email_sends SET status = ?, sent_at = CASE WHEN ? = 'sent' THEN ? ELSE sent_at END
        WHERE subscriber_id = ? AND entry_date = ? AND status = 'sending'`)
        .run(outcome, outcome, now.toISOString(), subscriberId, date);
    },
    /** Dry run: drop the claim so a real run can still deliver later. */
    release(subscriberId: number, date: string) {
      init();
      db.prepare(`DELETE FROM daily_email_sends WHERE subscriber_id = ? AND entry_date = ? AND status = 'sending'`).run(subscriberId, date);
    },
    sendRow(subscriberId: number, date: string) {
      init();
      return db.prepare(`SELECT kind, status, attempts FROM daily_email_sends WHERE subscriber_id = ? AND entry_date = ?`)
        .get(subscriberId, date) as { kind: SendKind; status: SendStatus; attempts: number } | undefined;
    },
    /** Lease lock shared by every process using this database. */
    acquireLock(name: string, holder: string, ttlMs: number, now = Date.now()): boolean {
      init();
      const result = db.prepare(`INSERT INTO daily_email_locks (name, holder, expires_at) VALUES (?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at
        WHERE daily_email_locks.expires_at <= ? OR daily_email_locks.holder = excluded.holder`)
        .run(name, holder, now + ttlMs, now);
      return result.changes > 0;
    },
    releaseLock(name: string, holder: string) {
      init();
      db.prepare(`DELETE FROM daily_email_locks WHERE name = ? AND holder = ?`).run(name, holder);
    },
    counts() {
      init();
      return db.prepare(`SELECT COUNT(*) AS total,
        COALESCE(SUM(status = 'active'), 0) AS active,
        COALESCE(SUM(status = 'unsubscribed'), 0) AS unsubscribed
        FROM daily_email_subscribers`).get() as { total: number; active: number; unsubscribed: number };
    },
    exportActive(): Subscriber[] {
      init();
      return db.prepare(`SELECT ${columns} FROM daily_email_subscribers WHERE status = 'active' ORDER BY id`).all() as Subscriber[];
    },
  };
}

export type DailyEmailStore = ReturnType<typeof createDailyEmailStore>;

// Spreadsheet formula injection protection, including leading whitespace.
export function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[\s]*[=+\-@]/.test(text)) text = "'" + text;
  return `"${text.replace(/"/g, '""')}"`;
}

export function exportCsv(rows: Subscriber[]) {
  const fields: (keyof Subscriber)[] = [
    "email", "firstName", "createdAt", "source", "medium", "campaign", "content",
    "consentVersion", "consentedAt", "status",
  ];
  return "\uFEFF" + [fields.map(csvCell).join(","),
    ...rows.map(row => fields.map(field => csvCell(row[field])).join(","))].join("\r\n");
}
