import type { Express, RequestHandler } from "express";
import type Database from "better-sqlite3";
import { loadContent } from "./content";
import { createDailyEmailStore } from "./store";
import { sendDailyEmail } from "./email";
import { registerDailyEmail } from "./routes";
import { startDailyEmailScheduler, type JobDeps } from "./job";

let jobDeps: JobDeps | null = null;

/** Called from registerRoutes(): validates content and mounts the routes. */
export function setupDailyEmail(app: Express, opts: { sqlite: Database.Database; ownerGuard: RequestHandler }) {
  const content = loadContent();
  const store = createDailyEmailStore(opts.sqlite);
  try { store.init(); } catch (error) {
    console.error("[daily-email] table init failed:", error instanceof Error ? error.message : "unknown error");
  }
  registerDailyEmail(app, { store, content, ownerGuard: opts.ownerGuard, send: sendDailyEmail });
  jobDeps = { store, content, send: sendDailyEmail };
}

/** Called from server/index.ts at boot (not in tests). Each tick checks DAILY_EMAIL_SEND_ENABLED. */
export function startDailyEmail() {
  if (!jobDeps) return;
  startDailyEmailScheduler(jobDeps);
}

export { DAILY_EMAIL_CORS_PATHS } from "./routes";
