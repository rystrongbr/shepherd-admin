import { sgSendMail } from "../email/sendgrid-client";
import { emailConfig } from "../email/config";
import { REPLY_TO, SENDGRID_CATEGORY, fromAddress } from "./config";
import type { Rendered } from "./render";

export type Outgoing = { to: string; rendered: Rendered; unsubscribeUrl: string; kind: "welcome" | "daily" };
/**
 * "not_sent" = dry run or no SendGrid key: nothing left the server, so the
 * caller releases its claim and a later real run can still deliver.
 */
export type SendOutcome = "sent" | "failed" | "not_sent";
export type Sender = (message: Outgoing) => Promise<SendOutcome>;

export function listUnsubscribeHeaders(unsubscribeUrl: string): Record<string, string> {
  // RFC 2369 + RFC 8058 one-click. The URL accepts POST without a body check.
  return {
    "List-Unsubscribe": `<${unsubscribeUrl}>, <mailto:${REPLY_TO}?subject=unsubscribe>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/**
 * Production sender. Respects EMAIL_DRY_RUN (emailConfig.dryRun). Never logs
 * the recipient address (sgSendMail redactRecipient).
 */
export const sendDailyEmail: Sender = async message => {
  if (emailConfig.dryRun || !process.env.SENDGRID_API_KEY) return "not_sent";
  const from = fromAddress();
  try {
    const result = await sgSendMail({
      apiKey: process.env.SENDGRID_API_KEY,
      fromEmail: from.email,
      fromName: from.name,
    }, {
      to: message.to,
      subject: message.rendered.subject,
      html: message.rendered.html,
      text: message.rendered.text,
      categories: [SENDGRID_CATEGORY],
      customArgs: { daily_email_kind: message.kind },
      replyTo: REPLY_TO,
      headers: listUnsubscribeHeaders(message.unsubscribeUrl),
      redactRecipient: true,
    });
    return result.success ? "sent" : "failed";
  } catch {
    return "failed";
  }
};
