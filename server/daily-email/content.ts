import { z } from "zod";
import dailyVerses from "./content/daily-verses.json";

/**
 * Daily verse email content + approval gate.
 *
 * Only entries with `approved: true` are ever sent (daily job and the
 * late-joiner welcome). A missing or unapproved entry for a day means nothing
 * is sent that day.
 */

export const PLACEHOLDER_MARKER = "[placeholder]";
const SMART_LINK_PREFIX = "https://app.myshepherdapp.church/get?";
const LABEL = /^[a-z0-9_-]{1,32}$/;

const text = (max: number) => z.string().trim().min(1).max(max)
  .refine(value => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value), "control characters are not allowed");

export const entrySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(value => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value), "invalid date"),
  day: z.number().int().min(1).max(366),
  /** Small heading above the verse, e.g. "Today's verse". Defaults to "Today's verse". */
  kicker: text(40).optional(),
  subject: text(120),
  preheader: text(200),
  verseRef: text(80),
  verseText: text(2000),
  reflection: text(1200),
  question: text(400),
  ctaLabel: text(60).nullable(),
  ctaUrl: z.string().url().max(300).nullable(),
  /** Optional note from Ryan asking for feedback (readers reply to the email). */
  feedbackAsk: text(600).nullable().optional(),
  approved: z.boolean(),
}).strict().superRefine((entry, ctx) => {
  if ((entry.ctaLabel === null) !== (entry.ctaUrl === null)) {
    ctx.addIssue({ code: "custom", message: "ctaLabel and ctaUrl must both be set or both be null", path: ["ctaUrl"] });
  }
  if (entry.ctaUrl !== null) {
    let ok = entry.ctaUrl.startsWith(SMART_LINK_PREFIX);
    if (ok) {
      const params = new URL(entry.ctaUrl).searchParams;
      const src = params.get("src") ?? "", campaign = params.get("campaign") ?? "";
      ok = src === "daily_email" && LABEL.test(campaign);
    }
    if (!ok) {
      ctx.addIssue({
        code: "custom", path: ["ctaUrl"],
        message: "ctaUrl must be the smart link https://app.myshepherdapp.church/get?src=daily_email&campaign=<[a-z0-9_-]{1,32}>",
      });
    }
  }
  if (entry.approved) {
    const fields = [entry.subject, entry.preheader, entry.verseRef, entry.verseText, entry.reflection, entry.question, entry.ctaLabel ?? "", entry.kicker ?? "", entry.feedbackAsk ?? ""];
    if (fields.some(value => value.toLowerCase().includes(PLACEHOLDER_MARKER))) {
      ctx.addIssue({ code: "custom", message: "approved entries cannot contain placeholder text", path: ["approved"] });
    }
  }
});

export const contentSchema = z.array(entrySchema).min(1).superRefine((entries, ctx) => {
  const dates = new Set<string>();
  entries.forEach((entry, index) => {
    if (dates.has(entry.date)) ctx.addIssue({ code: "custom", message: `duplicate date ${entry.date}`, path: [index, "date"] });
    dates.add(entry.date);
  });
});

export type Entry = z.infer<typeof entrySchema>;

export type Content = {
  entries: Entry[];
  /** The entry for a date only if it exists AND is approved. */
  approvedEntry(date: string): Entry | null;
  /** Any entry (approved or not) for owner previews. */
  entry(date: string): Entry | null;
  /** First content date strictly after `date` (approved or not), for welcome copy. */
  nextDateAfter(date: string): string | null;
};

export function buildContent(raw: unknown): Content {
  const entries = contentSchema.parse(raw);
  const byDate = new Map(entries.map(e => [e.date, e]));
  const sortedDates = Array.from(byDate.keys()).sort();
  return {
    entries,
    approvedEntry: date => {
      const found = byDate.get(date);
      return found && found.approved === true ? found : null;
    },
    entry: date => byDate.get(date) ?? null,
    nextDateAfter: date => sortedDates.find(d => d > date) ?? null,
  };
}

const EMPTY: Content = {
  entries: [], approvedEntry: () => null, entry: () => null, nextDateAfter: () => null,
};

let loaded: Content | null = null;
/**
 * Validated at startup (first call from registerRoutes). An invalid file never
 * crashes the whole app: it logs loudly and disables all daily-email sends.
 * The test suite parses the same file with buildContent() and fails hard.
 */
export function loadContent(): Content {
  if (loaded) return loaded;
  try {
    loaded = buildContent(dailyVerses);
    const approved = loaded.entries.filter(e => e.approved).length;
    console.log(`[daily-email] content valid entries=${loaded.entries.length} approved=${approved}`);
  } catch (error) {
    const detail = error instanceof z.ZodError
      ? error.issues.slice(0, 10).map(i => `${i.path.join(".")}: ${i.message}`).join("; ")
      : "unknown error";
    console.error(`[daily-email] CONTENT INVALID — no daily emails will be sent. ${detail}`);
    loaded = EMPTY;
  }
  return loaded;
}

export const rawDailyVerses: unknown = dailyVerses;
