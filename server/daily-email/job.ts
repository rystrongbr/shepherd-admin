import * as cron from "node-cron";
import type { ScheduledTask } from "node-cron";
import { randomUUID } from "node:crypto";
import type { Content } from "./content";
import type { DailyEmailStore } from "./store";
import type { Sender } from "./email";
import { SEND_CRON_SCHEDULE, TIMEZONE, chicagoDate, isSendEnabled, unsubscribeUrl } from "./config";
import { firstEmailPhrase, renderDaily, renderWelcomeOnly, renderWelcomeWithEntry } from "./render";

const LOCK_NAME = "daily-verse-send";
const LOCK_TTL_MS = 30 * 60 * 1000;
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export type JobDeps = {
  store: DailyEmailStore;
  content: Content;
  send: Sender;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  /** Recipients per batch and pause between batches (SendGrid-friendly throttle). */
  batchSize?: number;
  batchPauseMs?: number;
  /** Lock holder id; unique per process by default. */
  holder?: string;
};

export type JobResult = {
  status: "disabled" | "no_entry" | "locked" | "done";
  date: string;
  sent: number; failed: number; notSent: number; skipped: number;
};

/**
 * Send today's (America/Chicago) approved entry to every active subscriber who
 * hasn't received it. Idempotent and restart-safe:
 *   - a lease lock in SQLite keeps two processes/ticks from running at once;
 *   - every send is claimed first via UNIQUE(subscriber_id, entry_date), so
 *     even without the lock nobody can be emailed twice for the same date;
 *   - a crash mid-send leaves the row "sending" and it is never re-sent
 *     (at-most-once beats a duplicate); failures are retried by later ticks.
 * Logs aggregate counts only.
 */
export async function runDailySend(deps: JobDeps): Promise<JobResult> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => new Date());
  const date = chicagoDate(now());
  const result: JobResult = { status: "done", date, sent: 0, failed: 0, notSent: 0, skipped: 0 };
  if (!isSendEnabled(env)) return { ...result, status: "disabled" };
  const entry = deps.content.approvedEntry(date);
  if (!entry) return { ...result, status: "no_entry" };

  const holder = deps.holder ?? `${process.pid}-${randomUUID()}`;
  if (!deps.store.acquireLock(LOCK_NAME, holder, LOCK_TTL_MS)) return { ...result, status: "locked" };
  const batchSize = deps.batchSize ?? 50;
  const pause = deps.batchPauseMs ?? 1000;
  try {
    let afterId = 0;
    for (;;) {
      const batch = deps.store.pendingRecipients(date, afterId, batchSize);
      if (!batch.length) break;
      for (const recipient of batch) {
        afterId = recipient.id;
        if (!deps.store.claim(recipient.id, date, "daily", now())) { result.skipped++; continue; }
        const url = unsubscribeUrl(recipient.token);
        let outcome: Awaited<ReturnType<Sender>> = "failed";
        try {
          outcome = await deps.send({ to: recipient.email, rendered: renderDaily(entry, url), unsubscribeUrl: url, kind: "daily" });
        } catch { outcome = "failed"; }
        if (outcome === "not_sent") { deps.store.release(recipient.id, date); result.notSent++; }
        else { deps.store.finish(recipient.id, date, outcome, now()); result[outcome]++; }
      }
      // Keep the lease alive on long runs, then throttle.
      deps.store.acquireLock(LOCK_NAME, holder, LOCK_TTL_MS);
      if (batch.length === batchSize && pause > 0) await sleep(pause);
    }
  } finally {
    deps.store.releaseLock(LOCK_NAME, holder);
  }
  if (result.sent || result.failed || result.notSent) {
    console.log(`[daily-email] send date=${date} day=${entry.day} sent=${result.sent} failed=${result.failed} not_sent=${result.notSent} skipped=${result.skipped}`);
  }
  return result;
}

export type WelcomeDeps = Pick<JobDeps, "store" | "content" | "send" | "now">;

/**
 * Welcome on signup. If today's entry is approved it IS the welcome (late
 * joiners start on the current day); otherwise a short note saying when the
 * first email comes. Either way today is recorded for this subscriber first,
 * so the morning job can't send them a second email today.
 */
export async function sendWelcome(deps: WelcomeDeps, subscriberId: number): Promise<"sent" | "failed" | "not_sent" | "skipped"> {
  const now = deps.now ?? (() => new Date());
  const today = chicagoDate(now());
  const recipient = deps.store.recipient(subscriberId);
  if (!recipient) return "skipped";
  const url = unsubscribeUrl(recipient.token);
  const entry = deps.content.approvedEntry(today);
  if (entry) {
    if (!deps.store.claim(subscriberId, today, "welcome", now())) return "skipped";
    let outcome: Awaited<ReturnType<Sender>> = "failed";
    try {
      outcome = await deps.send({
        to: recipient.email, rendered: renderWelcomeWithEntry(entry, recipient.firstName, url), unsubscribeUrl: url, kind: "welcome",
      });
    } catch { outcome = "failed"; }
    // A failed welcome stays retryable: the next catch-up tick sends today's entry.
    if (outcome === "not_sent") deps.store.release(subscriberId, today);
    else deps.store.finish(subscriberId, today, outcome, now());
    return outcome;
  }
  // No approved entry today: block today's slot so nothing else goes out today.
  deps.store.claim(subscriberId, today, "welcome", now(), "skipped");
  try {
    return await deps.send({
      to: recipient.email,
      rendered: renderWelcomeOnly(recipient.firstName, firstEmailPhrase(today, deps.content.nextDateAfter(today)), url),
      unsubscribeUrl: url, kind: "welcome",
    });
  } catch { return "failed"; }
}

let task: ScheduledTask | null = null;
/**
 * In-process scheduler. Ticks at 06:00 America/Chicago and every 15 minutes
 * through 11:45 so a restart/deploy around 6 AM still delivers (the claim
 * table makes extra ticks no-ops). Every tick re-checks DAILY_EMAIL_SEND_ENABLED.
 */
export function startDailyEmailScheduler(deps: JobDeps) {
  if (task) return task;
  let running = false;
  task = cron.schedule(SEND_CRON_SCHEDULE, async () => {
    if (running || !isSendEnabled(deps.env ?? process.env)) return;
    running = true;
    try { await runDailySend(deps); }
    catch (error) { console.error("[daily-email] send job failed:", error instanceof Error ? error.message : "unknown error"); }
    finally { running = false; }
  }, { timezone: TIMEZONE });
  console.log(`[daily-email] scheduler registered schedule="${SEND_CRON_SCHEDULE}" tz=${TIMEZONE}`);
  return task;
}
