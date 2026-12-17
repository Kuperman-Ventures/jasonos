/**
 * Turn a matched sent-mail follow-up into a contact_touches row so cadence
 * resets when Jason emails someone — even if Gmail outreach sync missed the
 * thread (mass sends used to truncate at 100 threads).
 */

import { outlookTouchExternalId } from "@/lib/integrations/outlook-mail";
import { gmailThreadUrl } from "@/lib/integrations/gmail-links";
import { OUTLOOK_WRAP_EMAIL } from "@/lib/integrations/unwrap-forwarded-mail";
import type { ContactTouchInput } from "@/lib/outreach/touch-capture";
import type { MailAddress, SentMailHit } from "@/lib/outreach/sent-followups";

export type SentFollowupContactRef = { id: string };

export type SentFollowupTouchRecord = {
  account_email: string;
  gmail_thread_id: string;
  gmail_message_id: string;
  subject: string | null;
  recipients: MailAddress[];
  to_line: string | null;
  sent_at: string;
  snippet: string | null;
  thread_url?: string | null;
};

/** Keep in sync with google-tokens GMAIL_ACCOUNT_EMAIL_ALIASES (no server-only). */
const PERSONAL_GMAIL_ALIASES = new Set([
  "jasonkuperman@gmail.com",
  "jskuperman@gmail.com",
]);

function isPersonalGmailAccount(email: string): boolean {
  return PERSONAL_GMAIL_ALIASES.has(email.trim().toLowerCase());
}

function isOutlookAccount(accountEmail: string): boolean {
  return (
    accountEmail.trim().toLowerCase() === OUTLOOK_WRAP_EMAIL.trim().toLowerCase()
  );
}

/** Advisors = bare Gmail id; personal = gmail: prefix; Outlook = digest. */
export function externalIdForSentFollowupTouch(input: {
  accountEmail: string;
  messageId: string;
  contactId: string;
  firstMatched: boolean;
}): { source: "gmail" | "outlook"; external_id: string } {
  const messageId = input.messageId.trim();
  if (isOutlookAccount(input.accountEmail)) {
    return {
      source: "outlook",
      external_id: input.firstMatched
        ? outlookTouchExternalId(messageId)
        : outlookTouchExternalId(messageId, input.contactId),
    };
  }
  const base = isPersonalGmailAccount(input.accountEmail)
    ? `gmail:${messageId}`
    : messageId;
  return {
    source: "gmail",
    external_id: input.firstMatched ? base : `${base}::${input.contactId}`,
  };
}

/** Normalize a sent_email_followups row into the same shape mail scan uses. */
export function sentFollowupRecordToHit(
  row: SentFollowupTouchRecord
): SentMailHit {
  return {
    threadId: row.gmail_thread_id,
    messageId: row.gmail_message_id,
    subject: row.subject?.trim() || "(no subject)",
    sentAt: row.sent_at,
    snippet: row.snippet?.trim() || "",
    toLine: row.to_line?.trim() || "Unknown recipient",
    recipients: row.recipients,
    accountEmail: row.account_email,
    webLink: row.thread_url ?? null,
  };
}

/**
 * One outbound email touch per recipient that maps to a JasonOS contact.
 */
export function buildTouchesFromSentMailHits(
  hits: SentMailHit[],
  resolveEmail: (email: string) => SentFollowupContactRef | undefined
): ContactTouchInput[] {
  const touches: ContactTouchInput[] = [];
  for (const hit of hits) {
    const matched: { contactId: string; email: string }[] = [];
    const seen = new Set<string>();
    for (const addr of hit.recipients) {
      const contact = resolveEmail(addr.email);
      if (!contact || seen.has(contact.id)) continue;
      seen.add(contact.id);
      matched.push({ contactId: contact.id, email: addr.email });
    }
    if (!matched.length) continue;

    matched.forEach((row, index) => {
      const { source, external_id } = externalIdForSentFollowupTouch({
        accountEmail: hit.accountEmail,
        messageId: hit.messageId,
        contactId: row.contactId,
        firstMatched: index === 0,
      });
      touches.push({
        contact_id: row.contactId,
        channel: "email",
        direction: "outbound",
        touched_at: hit.sentAt,
        source,
        external_id,
        brief: hit.snippet?.trim() || "Email sent",
        subject: hit.subject || null,
        thread_url:
          hit.webLink?.trim() ||
          (source === "gmail"
            ? gmailThreadUrl(hit.threadId, hit.accountEmail)
            : null),
      });
    });
  }
  return touches;
}

/** Prefer the freshest hit when the same message appears twice. */
export function mergeSentMailHits(hits: SentMailHit[]): SentMailHit[] {
  const byMessage = new Map<string, SentMailHit>();
  for (const hit of hits) {
    const key = `${hit.accountEmail.trim().toLowerCase()}::${hit.messageId}`;
    const prev = byMessage.get(key);
    if (!prev || prev.sentAt < hit.sentAt) byMessage.set(key, hit);
  }
  return [...byMessage.values()];
}
