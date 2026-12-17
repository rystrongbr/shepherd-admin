# Daily verse email

"A verse and a question in your inbox each morning." Separate from the launch
waitlist (`server/waitlist`) and the church email module (`server/email`).

## Content and approval

- `content/daily-verses.json`: one everyday KJV entry per date (starting `2026-12-21`), with optional `kicker` and `feedbackAsk` (a short reply-to-Ryan question for early readers).
- Only entries with `"approved": true` are ever sent, by the 6 AM job or as a
  late joiner's welcome. If a day's entry is missing or unapproved, nothing is
  sent that day.
- `npm test` validates the file (`content.test.ts`) and checks that every
  non-placeholder `verseText` exactly matches the bundled KJV
  (`server/kjv/data/kjv.json`) for its `verseRef`. Placeholder text contains
  `[placeholder]` and can't be approved.
- At boot the file is validated again. If it's invalid, the app keeps running,
  logs `[daily-email] CONTENT INVALID`, and sends nothing.
- Preview any entry (owner session): `GET /api/daily-email/preview/2026-12-21`
  (add `?format=text` for the plain-text part). `GET /api/daily-email/entries`
  lists every entry and whether it's approved.

## Endpoints

| Method | Path | Access |
| --- | --- | --- |
| POST, OPTIONS | `/api/daily-email/subscribe` | Public, CORS: start., apex and www. myshepherdapp.church |
| GET | `/daily-email/unsubscribe?token=…` | Public confirm page (GET never unsubscribes) |
| POST | `/daily-email/unsubscribe?token=…` | Public, used by the confirm form and RFC 8058 one-click |
| GET | `/api/daily-email/subscribers` | Owner: counts + flags |
| GET | `/api/daily-email/export` | Owner: CSV of active subscribers |
| GET | `/api/daily-email/entries`, `/api/daily-email/preview/:date` | Owner |

Signup JSON: `{ email, firstName?, consent: true, consentVersion: "daily-verse-email-2026-11-28", website: "" (honeypot), source?, medium?, campaign?, content? }`.
The response is always `{ ok: true }` for valid input, so it never reveals whether an address is already subscribed.

## Sending

- Scheduler: `*/15 6-11 * * *` America/Chicago. The 06:00 tick does the send.
  Later ticks only catch up after a restart and retry failures (up to 3
  attempts). They don't send anything new.
- `daily_email_sends` is unique on (subscriber, entry date), and every send is
  claimed before it goes out, so nobody gets the same day twice, even if the
  job runs twice or two instances run at once. A SQLite lease lock
  (`daily_email_locks`) serializes the runs.
- `EMAIL_DRY_RUN=true` (the default outside production) or a missing
  `SENDGRID_API_KEY` means nothing is sent and nothing is recorded as sent.
- Logs record aggregate counts only.

## Env

- `DAILY_EMAIL_SIGNUP_ENABLED=true`: opens signup (otherwise returns 503).
- `DAILY_EMAIL_SEND_ENABLED=true`: lets the daily job send.
- `DAILY_EMAIL_FROM` / `DAILY_EMAIL_FROM_NAME`: optional, default `ryan@myshepherdapp.church` / `Ryan at My Shepherd`.
- Uses the existing `SENDGRID_API_KEY` and `EMAIL_DRY_RUN`.
