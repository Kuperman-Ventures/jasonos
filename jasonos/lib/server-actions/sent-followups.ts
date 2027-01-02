"use server";

import { revalidatePath } from "next/cache";
import { etToday } from "@/lib/dates";
import { appleMailMessageUrl } from "@/lib/integrations/apple-mail-links";
import {
  getGmailThreadForAccount,
  listGoogleSentMailHits,
  type GmailThreadMessage,
} from "@/lib/integrations/gmail";
import { shouldCountGmailMessageForTouch } from "@/lib/integrations/gmail-labels";
import {
  listOutlookConversationMessages,
  listOutlookSentMailHits,
} from "@/lib/integrations/outlook";
import { OUTLOOK_ACCOUNT_EMAIL } from "@/lib/integrations/outlook-tokens";
import { isFromMe } from "@/lib/outreach/contact-lookup";
import { buildContactLookup } from "@/lib/outreach/email-matching";
import { recordUserAction } from "@/lib/actions/action-log";
import { followUpDetail } from "@/lib/actions/action-log-format";
import { appendSyncLog } from "@/lib/outreach/sync-log";
import { SUGGESTED_SCAN_DAYS_BACK } from "@/lib/outreach/suggested-scan";
import {
  followUpDueYmd,
  followupDaysOverdue,
  isFollowupDue,
  latestHitPerThread,
  planSentFollowupUpsert,
  recipientsIncludeContact,
  sentFollowupKey,
  threadHasInboundReply,
  type ExistingSentFollowup,
  type MailAddress,
  type SentFollowupStatus,
  type SentMailHit,
} from "@/lib/outreach/sent-followups";
import {
  buildTouchesFromSentMailHits,
  mergeSentMailHits,
  sentFollowupRecordToHit,
} from "@/lib/outreach/sent-followup-touches";
import { insertContactTouches } from "@/lib/outreach/touch-capture";
import { createServiceRoleClient } from "@/lib/supabase/server";

export interface SentEmailFollowup {
  id: string;
  subject: string;
  toLine: string;
  recipients: MailAddress[];
  sentAt: string;
  snippet: string | null;
  status: SentFollowupStatus;
  followUpDays: number | null;
  followUpDue: string | null;
  gmailThreadId: string;
  /** Apple Mail message:// URL when RFC 822 Message-ID is known. */
  appleMailUrl: string | null;
  accountEmail: string;
  daysOverdue: number;
  /** First recipient that matches a JasonOS contact, when known. */
  contactId: string | null;
  contactName: string | null;
}

export interface SentThreadMessageView {
  id: string;
  from: string;
  to: string;
  date: string;
  subject: string;
  body: string;
  fromMe: boolean;
}

type ActionResult = { ok: true } | { ok: false; error: string };

function hasConfig() {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

interface FollowupRow {
  id: string;
  account_email: string;
  gmail_thread_id: string;
  gmail_message_id: string;
  subject: string | null;
  recipients: unknown;
  to_line: string | null;
  sent_at: string;
  snippet: string | null;
  status: SentFollowupStatus;
  follow_up_days: number | null;
  follow_up_due: string | null;
  thread_url?: string | null;
  rfc822_message_id?: string | null;
}

function asRecipients(value: unknown): MailAddress[] {
  if (!Array.isArray(value)) return [];
  const out: MailAddress[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const email = (item as { email?: unknown }).email;
    const name = (item as { name?: unknown }).name;
    if (typeof email !== "string" || !email.includes("@")) continue;
    out.push({
      email,
      name: typeof name === "string" && name.trim() ? name : null,
    });
  }
  return out;
}

function toView(
  row: FollowupRow,
  today = etToday(),
  contact: { id: string; name: string } | null = null
): SentEmailFollowup {
  const due = row.follow_up_due?.slice(0, 10) ?? null;
  return {
    id: row.id,
    subject: row.subject?.trim() || "(no subject)",
    toLine: row.to_line?.trim() || "Unknown recipient",
    recipients: asRecipients(row.recipients),
    sentAt: row.sent_at,
    snippet: row.snippet,
    status: row.status,
    followUpDays: row.follow_up_days,
    followUpDue: due,
    gmailThreadId: row.gmail_thread_id,
    appleMailUrl: appleMailMessageUrl(row.rfc822_message_id),
    accountEmail: row.account_email,
    daysOverdue: due ? followupDaysOverdue(due, today) : 0,
    contactId: contact?.id ?? null,
    contactName: contact?.name ?? null,
  };
}

function contactForRecipients(
  recipients: MailAddress[],
  lookup: Awaited<ReturnType<typeof buildContactLookup>>
): { id: string; name: string } | null {
  for (const addr of recipients) {
    const hit = lookup.resolveEmail(addr.email);
    if (hit) return { id: hit.id, name: hit.name };
  }
  return null;
}

async function viewsWithContacts(
  rows: FollowupRow[],
  today = etToday()
): Promise<SentEmailFollowup[]> {
  if (!rows.length) return [];
  const lookup = await buildContactLookup();
  return rows.map((row) => {
    const recipients = asRecipients(row.recipients);
    return toView(row, today, contactForRecipients(recipients, lookup));
  });
}

function rowPayload(hit: SentMailHit, status: SentFollowupStatus) {
  return {
    account_email: hit.accountEmail,
    gmail_thread_id: hit.threadId,
    gmail_message_id: hit.messageId,
    subject: hit.subject,
    recipients: hit.recipients,
    to_line: hit.toLine,
    sent_at: hit.sentAt,
    snippet: hit.snippet || null,
    thread_url: hit.webLink?.trim() || null,
    rfc822_message_id: hit.rfc822MessageId?.trim() || null,
    status,
    follow_up_days: null,
    follow_up_due: null,
    decided_at: null,
    updated_at: new Date().toISOString(),
  };
}

export async function captureSentEmailFollowups(opts?: {
  daysBack?: number;
  runId?: string;
}): Promise<
  | {
      ok: true;
      scanned: number;
      created: number;
      updated: number;
      skipped: number;
      resolved: number;
      touchesInserted: number;
      cadenceUpdates: number;
    }
  | { ok: false; error: string; unavailable?: boolean }
> {
  const result = await captureSentEmailFollowupsInner(opts);
  if (result.ok) {
    await appendSyncLog(
      "sent-followups",
      {
        ok: true,
        scanned: result.scanned,
        created: result.created,
        updated: result.updated,
        skipped: result.skipped,
        resolved: result.resolved,
        inserted: result.created,
        touchesInserted: result.touchesInserted,
        cadenceUpdates: result.cadenceUpdates,
      },
      opts?.runId
    );
  } else if (result.error !== "Not configured") {
    await appendSyncLog(
      "sent-followups",
      {
        ok: false,
        unavailable: result.unavailable === true,
        error: result.error,
      },
      opts?.runId
    );
  }
  return result;
}

async function openRowHasInboundReply(row: {
  account_email: string;
  gmail_thread_id: string;
  gmail_message_id: string;
  sent_at: string;
}): Promise<boolean> {
  const account = (row.account_email || "").toLowerCase();
  if (account === OUTLOOK_ACCOUNT_EMAIL.toLowerCase()) {
    const messages = await listOutlookConversationMessages(row.gmail_thread_id);
    return threadHasInboundReply({
      messages,
      afterSentAt: row.sent_at,
      sentMessageId: row.gmail_message_id,
      isFromMe,
    });
  }
  const thread = await getGmailThreadForAccount(
    row.gmail_thread_id,
    row.account_email
  );
  if (!thread?.messages?.length) return false;
  return threadHasInboundReply({
    messages: thread.messages
      .filter((msg) =>
        shouldCountGmailMessageForTouch({
          labelIds: msg.labelIds,
          fromMe: isFromMe(msg.from ?? ""),
        })
      )
      .map((msg) => ({
        id: msg.id,
        from: msg.from ?? "",
        date: msg.date ?? "",
      })),
    afterSentAt: row.sent_at,
    sentMessageId: row.gmail_message_id,
    isFromMe,
  });
}

async function captureSentEmailFollowupsInner(opts?: {
  daysBack?: number;
}): Promise<
  | {
      ok: true;
      scanned: number;
      created: number;
      updated: number;
      skipped: number;
      resolved: number;
      touchesInserted: number;
      cadenceUpdates: number;
    }
  | { ok: false; error: string; unavailable?: boolean }
> {
  if (!hasConfig()) return { ok: false, error: "Not configured" };
  const daysBack = opts?.daysBack ?? SUGGESTED_SCAN_DAYS_BACK;

  const [google, outlook, lookup] = await Promise.all([
    listGoogleSentMailHits({ daysBack }),
    listOutlookSentMailHits({ daysBack }),
    buildContactLookup(),
  ]);

  if (!google.configured && !outlook.configured) {
    return {
      ok: false,
      unavailable: true,
      error: "No mail account connected for sent follow-ups.",
    };
  }

  const isContactEmail = (email: string) => Boolean(lookup.resolveEmail(email));
  const allHits = latestHitPerThread([
    ...(google.data ?? []),
    ...(outlook.data ?? []),
  ]);
  // Only stage outbound that reached someone already in People.
  const hits = allHits.filter((hit) =>
    recipientsIncludeContact(hit.recipients, isContactEmail)
  );
  if (
    !allHits.length &&
    ((google.error && google.configured) || (outlook.error && outlook.configured))
  ) {
    return {
      ok: false,
      error: [google.error, outlook.error].filter(Boolean).join(" · "),
    };
  }

  const sb = createServiceRoleClient();
  const threadIds = [...new Set(hits.map((hit) => hit.threadId))];
  const existing = new Map<string, ExistingSentFollowup>();
  if (threadIds.length) {
    const { data, error } = await sb
      .from("sent_email_followups")
      .select("account_email, gmail_thread_id, gmail_message_id, sent_at, status")
      .in("gmail_thread_id", threadIds);
    if (error) return { ok: false, error: error.message };
    for (const row of data ?? []) {
      const account = row.account_email as string;
      const threadId = row.gmail_thread_id as string;
      existing.set(sentFollowupKey(account, threadId), {
        threadId,
        messageId: row.gmail_message_id as string,
        sentAt: row.sent_at as string,
        status: row.status as SentFollowupStatus,
      });
    }
  }

  let created = 0;
  let updated = 0;
  let skipped = allHits.length - hits.length;
  for (const hit of hits) {
    const key = sentFollowupKey(hit.accountEmail, hit.threadId);
    const plan = planSentFollowupUpsert(existing.get(key), hit);
    if (plan.action === "skip") {
      skipped += 1;
      // Backfill Apple Mail Message-ID on rows staged before we stored it.
      if (hit.rfc822MessageId?.trim()) {
        await sb
          .from("sent_email_followups")
          .update({
            rfc822_message_id: hit.rfc822MessageId.trim(),
            updated_at: new Date().toISOString(),
          })
          .eq("account_email", hit.accountEmail)
          .eq("gmail_thread_id", hit.threadId)
          .is("rfc822_message_id", null);
      }
      continue;
    }
    if (plan.action === "insert") {
      const { error } = await sb
        .from("sent_email_followups")
        .insert(rowPayload(hit, "new"));
      if (error) return { ok: false, error: error.message };
      created += 1;
      continue;
    }
    const { error } = await sb
      .from("sent_email_followups")
      .update(rowPayload(hit, "new"))
      .eq("account_email", hit.accountEmail)
      .eq("gmail_thread_id", hit.threadId);
    if (error) return { ok: false, error: error.message };
    updated += 1;
  }

  // Cadence: every matched send becomes a contact_touch (deduped), including
  // follow-ups already staged in the DB that Gmail outreach sync may have missed.
  const sinceIso = new Date(
    Date.now() - daysBack * 24 * 60 * 60 * 1000
  ).toISOString();
  const { data: recentFollowups, error: recentErr } = await sb
    .from("sent_email_followups")
    .select(
      "account_email, gmail_thread_id, gmail_message_id, subject, recipients, to_line, sent_at, snippet, thread_url"
    )
    .gte("sent_at", sinceIso);
  if (recentErr) return { ok: false, error: recentErr.message };

  const dbHits = (recentFollowups ?? []).map((row) =>
    sentFollowupRecordToHit({
      account_email: row.account_email as string,
      gmail_thread_id: row.gmail_thread_id as string,
      gmail_message_id: row.gmail_message_id as string,
      subject: (row.subject as string | null) ?? null,
      recipients: asRecipients(row.recipients),
      to_line: (row.to_line as string | null) ?? null,
      sent_at: row.sent_at as string,
      snippet: (row.snippet as string | null) ?? null,
      thread_url: (row.thread_url as string | null) ?? null,
    })
  );
  const touchHits = mergeSentMailHits([...hits, ...dbHits]).filter((hit) =>
    recipientsIncludeContact(hit.recipients, isContactEmail)
  );
  const touchResult = await insertContactTouches(
    buildTouchesFromSentMailHits(touchHits, (email) => {
      const contact = lookup.resolveEmail(email);
      return contact ? { id: contact.id } : undefined;
    })
  );
  if (touchResult.errors.length) {
    return { ok: false, error: touchResult.errors.join(" · ") };
  }

  // Drop open review rows that are no longer in-scope (not a JasonOS contact).
  const { data: openRows, error: openErr } = await sb
    .from("sent_email_followups")
    .select(
      "id, account_email, gmail_thread_id, gmail_message_id, sent_at, status, recipients"
    )
    .in("status", ["new", "scheduled"]);
  if (openErr) return { ok: false, error: openErr.message };

  let resolved = 0;
  const now = new Date().toISOString();
  const replyChecks: {
    id: string;
    account_email: string;
    gmail_thread_id: string;
    gmail_message_id: string;
    sent_at: string;
  }[] = [];

  for (const row of openRows ?? []) {
    const recipients = asRecipients(row.recipients);
    if (!recipientsIncludeContact(recipients, isContactEmail)) {
      const { error } = await sb
        .from("sent_email_followups")
        .update({
          status: "dismissed",
          follow_up_days: null,
          follow_up_due: null,
          decided_at: now,
          updated_at: now,
        })
        .eq("id", row.id)
        .in("status", ["new", "scheduled"]);
      if (error) return { ok: false, error: error.message };
      resolved += 1;
      continue;
    }
    replyChecks.push({
      id: row.id as string,
      account_email: row.account_email as string,
      gmail_thread_id: row.gmail_thread_id as string,
      gmail_message_id: row.gmail_message_id as string,
      sent_at: row.sent_at as string,
    });
  }

  // Cap reply scans so Sync stays responsive on large queues.
  const replyBatch = replyChecks.slice(0, 40);
  for (let i = 0; i < replyBatch.length; i += 4) {
    const chunk = replyBatch.slice(i, i + 4);
    const flags = await Promise.all(chunk.map((row) => openRowHasInboundReply(row)));
    for (let j = 0; j < chunk.length; j += 1) {
      if (!flags[j]) continue;
      const { error } = await sb
        .from("sent_email_followups")
        .update({
          status: "done",
          decided_at: now,
          updated_at: now,
        })
        .eq("id", chunk[j]!.id)
        .in("status", ["new", "scheduled"]);
      if (error) return { ok: false, error: error.message };
      resolved += 1;
    }
  }

  revalidatePath("/outreach/sent");
  revalidatePath("/");
  return {
    ok: true,
    scanned: allHits.length,
    created,
    updated,
    skipped,
    resolved,
    touchesInserted: touchResult.inserted,
    cadenceUpdates: touchResult.cadenceUpdates,
  };
}

export async function getSentEmailFollowups(): Promise<SentEmailFollowup[]> {
  if (!hasConfig()) return [];
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("sent_email_followups")
    .select("*")
    .eq("status", "new")
    .order("sent_at", { ascending: false });
  if (error) {
    console.error("[sent-followups.list]", error);
    return [];
  }
  return viewsWithContacts((data ?? []) as FollowupRow[]);
}

export async function getNewSentFollowupCount(): Promise<number> {
  const rows = await getSentEmailFollowups();
  return rows.length;
}

export async function getDueSentEmailFollowups(): Promise<SentEmailFollowup[]> {
  if (!hasConfig()) return [];
  const today = etToday();
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("sent_email_followups")
    .select("*")
    .eq("status", "scheduled")
    .lte("follow_up_due", today)
    .order("follow_up_due", { ascending: true });
  if (error) {
    console.error("[sent-followups.due]", error);
    return [];
  }
  const views = await viewsWithContacts((data ?? []) as FollowupRow[], today);
  return views.filter((row) => isFollowupDue(row.followUpDue, today));
}

/** @deprecated Use getSentEmailFollowups — Home mirrors Networking → Follow Up. */
export async function getHomeSentEmailFollowups(): Promise<SentEmailFollowup[]> {
  return getSentEmailFollowups();
}

async function logSentDecision(
  sb: ReturnType<typeof createServiceRoleClient>,
  id: string,
  verb: string,
  detail?: string | null
) {
  const { data } = await sb
    .from("sent_email_followups")
    .select("subject,to_line")
    .eq("id", id)
    .maybeSingle();
  const subject = typeof data?.subject === "string" ? data.subject.trim() : "";
  const to = typeof data?.to_line === "string" ? data.to_line.trim() : "";
  const extra = subject && to ? `To ${to}` : null;
  const line = [detail, extra].filter(Boolean).join(" · ");
  await recordUserAction({
    verb,
    area: "Email follow-up",
    subject: subject || to || "Email",
    detail: line || null,
    targetTable: "sent_email_followups",
    targetId: id,
  });
}

export async function scheduleSentEmailFollowup(
  id: string,
  days: number
): Promise<ActionResult> {
  if (!hasConfig()) return { ok: false, error: "Not configured" };
  const due = followUpDueYmd(etToday(), days);
  if (!due) return { ok: false, error: "Enter a number of days from 1 to 365." };
  const sb = createServiceRoleClient();
  const now = new Date().toISOString();
  const { data, error } = await sb
    .from("sent_email_followups")
    .update({
      status: "scheduled",
      follow_up_days: days,
      follow_up_due: due,
      decided_at: now,
      updated_at: now,
    })
    .eq("id", id)
    .select("id");
  if (error) return { ok: false, error: error.message };
  if (!data?.length) return { ok: false, error: "That email is no longer in the list." };
  await logSentDecision(sb, id, "Snoozed", followUpDetail(days, due));
  revalidatePath("/outreach/sent");
  revalidatePath("/");
  return { ok: true };
}

export async function dismissSentEmailFollowup(id: string): Promise<ActionResult> {
  if (!hasConfig()) return { ok: false, error: "Not configured" };
  const sb = createServiceRoleClient();
  const now = new Date().toISOString();
  const { error } = await sb
    .from("sent_email_followups")
    .update({
      status: "dismissed",
      follow_up_days: null,
      follow_up_due: null,
      decided_at: now,
      updated_at: now,
    })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  await logSentDecision(sb, id, "No follow-up");
  revalidatePath("/outreach/sent");
  revalidatePath("/");
  return { ok: true };
}

export async function completeSentEmailFollowup(id: string): Promise<ActionResult> {
  if (!hasConfig()) return { ok: false, error: "Not configured" };
  const sb = createServiceRoleClient();
  const now = new Date().toISOString();
  const { error } = await sb
    .from("sent_email_followups")
    .update({
      status: "done",
      decided_at: now,
      updated_at: now,
    })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  await logSentDecision(sb, id, "Done");
  revalidatePath("/");
  revalidatePath("/outreach/sent");
  return { ok: true };
}

function messageBody(msg: GmailThreadMessage): string {
  const plain = msg.plaintextBody?.replace(/\r\n/g, "\n").trim();
  if (plain) return plain.slice(0, 8000);
  const html = msg.htmlBody ?? "";
  const stripped = html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return (stripped || msg.snippet || "").slice(0, 8000);
}

export async function getSentEmailThread(
  id: string
): Promise<
  | { ok: true; messages: SentThreadMessageView[] }
  | { ok: false; error: string }
> {
  if (!hasConfig()) return { ok: false, error: "Not configured" };
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("sent_email_followups")
    .select("gmail_thread_id, account_email, thread_url")
    .eq("id", id)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!data?.gmail_thread_id) return { ok: false, error: "That email is gone." };

  const account = ((data.account_email as string) || "").toLowerCase();
  if (account === OUTLOOK_ACCOUNT_EMAIL.toLowerCase()) {
    return {
      ok: false,
      error:
        "Open this thread in Outlook (link above). Inline Outlook preview is not wired yet.",
    };
  }

  const thread = await getGmailThreadForAccount(
    data.gmail_thread_id as string,
    (data.account_email as string) || ""
  );
  if (!thread) {
    return { ok: false, error: "Couldn't load that thread from Gmail." };
  }
  const messages = thread.messages
    .filter((msg) =>
      shouldCountGmailMessageForTouch({
        labelIds: msg.labelIds,
        fromMe: isFromMe(msg.from ?? ""),
      })
    )
    .map((msg) => ({
      id: msg.id,
      from: msg.from?.trim() || "Unknown",
      to: msg.to?.trim() || "",
      date: msg.date || "",
      subject: msg.subject?.trim() || "(no subject)",
      body: messageBody(msg),
      fromMe: isFromMe(msg.from ?? ""),
    }));
  return { ok: true, messages };
}
