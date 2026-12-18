// Gmail adapter — overnight reply intake for the Morning Brief.
// Uses the OAuth2 refresh token stored in jasonos.user_integrations
// (provider='google'). Falls back to empty + configured:false if no token.

import "server-only";
import { emptyResult, type IntegrationResult } from "./_base";
import { isFromMe, isMyOwnAddress } from "@/lib/outreach/email-matching";
import { gmailThreadUrl } from "@/lib/integrations/gmail-links";
import {
  looksLikeOutlookWrap,
  parseForwardedMailDate,
  unwrapOutlookForward,
} from "@/lib/integrations/unwrap-forwarded-mail";
import { pickJobListingUrl } from "@/lib/integrations/job-listing-urls";
import { etYmd, gmailAfterSlashDate } from "@/lib/dates";
import type { ParticipantMailThread, ParticipantSearch } from "@/lib/meeting-prep/email-threads";
import {
  getGoogleAccessToken,
  listGoogleAccessTokens,
} from "@/lib/integrations/google-tokens";
import {
  latestHitPerThread,
  qualifySentMessage,
  type SentMailHit,
} from "@/lib/outreach/sent-followups";
import type { SentRecipientTouch } from "@/lib/outreach/meeting-followups";
import {
  isCalendarInviteSubject,
  isCalendarProxyAddress,
} from "@/lib/outreach/mail-noise";
import {
  GMAIL_EXCLUDE_DRAFTS_QUERY,
  GMAIL_SENT_MAIL_QUERY,
  shouldCountGmailMessageForTouch,
} from "@/lib/integrations/gmail-labels";
import { collectGmailThreadPages } from "@/lib/integrations/gmail-thread-pages";
import {
  buildHtmlRawMessage,
  buildPlainTextRawMessage,
} from "@/lib/integrations/gmail-mime";

export { encodeMimeHeader } from "@/lib/integrations/gmail-mime";

export interface GmailReply {
  id: string;
  threadId: string;
  fromEmail: string;
  fromName?: string;
  subject: string;
  snippet: string;
  receivedAt: string;
  summary?: string;        // optional Sonnet 1-liner, populated downstream
  labelIds?: string[];
}

export interface GmailThread {
  id: string;
  snippet?: string;
  historyId?: string;
}

export interface GmailThreadMessage {
  id: string;
  threadId: string;
  from?: string;
  to?: string;
  cc?: string;
  subject?: string;
  date?: string;
  snippet?: string;
  plaintextBody?: string;
  htmlBody?: string;
  /** RFC 822 Message-ID header (for Apple Mail message:// links). */
  rfc822MessageId?: string;
  /** Epoch ms from Gmail internalDate, when fetched. */
  internalDate?: number;
  labelIds?: string[];
}

export interface GmailLabel {
  id: string;
  name: string;
  type?: string;
  messagesTotal?: number;
}

export interface ResolvedJobAlertLink {
  /** Id from the brief URL (message or thread). */
  sourceId: string;
  threadId: string | null;
  /** Permalink that opens the conversation in the right mailbox. */
  gmailUrl: string | null;
  /** Best job-listing URL extracted from the alert email, when found. */
  jobUrl: string | null;
}

export interface GmailThreadFull {
  id: string;
  messages: GmailThreadMessage[];
}

const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1";

/** True when Advisors Google or personal Gmail has a usable token. */
export async function isGmailConnected(): Promise<boolean> {
  return (await listGoogleAccessTokens()).length > 0;
}

async function getAccessToken(explicit?: string): Promise<string | null> {
  if (explicit) return explicit;
  const advisors = await getGoogleAccessToken();
  if (advisors) return advisors;
  const tokens = await listGoogleAccessTokens();
  return tokens[0]?.token ?? null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function gmailFetch<T>(path: string, accessToken: string): Promise<T> {
  // Gmail rate-limits concurrent + per-user requests; retry 429/5xx with
  // exponential backoff + jitter instead of failing the whole scan.
  const maxAttempts = 5;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${GMAIL_BASE}${path}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
    if (res.ok) return (await res.json()) as T;

    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= maxAttempts) {
      const txt = await res.text().catch(() => "");
      throw new Error(`Gmail ${res.status} ${path} :: ${txt.slice(0, 200)}`);
    }
    const backoff = Math.min(2000, 250 * 2 ** (attempt - 1));
    await sleep(backoff + Math.floor(Math.random() * 200));
  }
}

/**
 * Map over items with bounded concurrency (Gmail rejects too many concurrent
 * requests per user). Preserves input order in the output array.
 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i], i);
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, worker);
  await Promise.all(workers);
  return results;
}

interface GmailListResp {
  messages?: { id: string; threadId: string }[];
  nextPageToken?: string;
}
interface GmailThreadsListResp {
  threads?: GmailThread[];
  nextPageToken?: string;
}
interface GmailMsgResp {
  id: string;
  threadId: string;
  snippet?: string;
  internalDate?: string;
  labelIds?: string[];
  payload?: GmailPayload;
}

interface GmailThreadResp {
  id: string;
  messages?: GmailMsgResp[];
}

interface GmailPayload {
  headers?: { name: string; value: string }[];
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPayload[];
}

function parseFrom(value: string | undefined): { email: string; name?: string } {
  if (!value) return { email: "" };
  const m = value.match(/^(.*?)<([^>]+)>$/);
  if (m) return { name: m[1].trim().replace(/^"|"$/g, "") || undefined, email: m[2].trim() };
  return { email: value.trim() };
}

async function fetchOvernightRepliesForToken(
  access: string,
  afterEpoch: number,
  max: number
): Promise<GmailReply[]> {
  const q = encodeURIComponent(`is:inbox after:${afterEpoch} -from:me`);
  const list = await gmailFetch<GmailListResp>(
    `/users/me/messages?maxResults=${max}&q=${q}`,
    access
  );
  const messages = list.messages ?? [];
  const detailed = await mapWithConcurrency(messages, 5, (m) =>
    gmailFetch<GmailMsgResp>(
      `/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=Reply-To`,
      access
    )
  );
  const hydrated = await hydrateOutlookWraps(detailed, access);
  const replies: GmailReply[] = [];
  for (const d of hydrated) {
    const mapped = mapGmailMessage(d);
    if (!mapped.from || isFromMe(mapped.from)) continue;
    const from = parseFrom(mapped.from);
    if (!from.email || isMyOwnAddress(from.email)) continue;
    const ts = messageCommunicationTimeMs(mapped);
    const snippet = (mapped.plaintextBody || mapped.snippet || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200);
    replies.push({
      id: d.id,
      threadId: d.threadId,
      fromEmail: from.email,
      fromName: from.name,
      subject: mapped.subject ?? "(no subject)",
      snippet,
      receivedAt: new Date(ts).toISOString(),
      labelIds: d.labelIds,
    });
  }
  return replies;
}

export async function getOvernightReplies(opts?: {
  sinceIso?: string;
  max?: number;
}): Promise<IntegrationResult<GmailReply[]>> {
  const tokens = await listGoogleAccessTokens();
  if (!tokens.length) return emptyResult([], false);

  try {
    const since = opts?.sinceIso ? new Date(opts.sinceIso) : new Date(Date.now() - 14 * 3600_000);
    const afterEpoch = Math.floor(since.getTime() / 1000);
    const max = opts?.max ?? 25;
    const replies: GmailReply[] = [];
    const errors: string[] = [];
    for (const { token, accountEmail } of tokens) {
      try {
        replies.push(...(await fetchOvernightRepliesForToken(token, afterEpoch, max)));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[gmail] overnight fetch failed (${accountEmail}):`, err);
        errors.push(`${accountEmail}: ${msg}`);
      }
    }
    if (!replies.length && errors.length) {
      return emptyResult([], true, errors.join(" · "));
    }
    return emptyResult(replies, true);
  } catch (err) {
    console.error("[gmail] overnight fetch failed:", err);
    return emptyResult([], true, err instanceof Error ? err.message : String(err));
  }
}

export interface EmailCounterparty {
  email: string;
  name?: string;
  direction: "inbound" | "outbound";
  subject?: string;
  dateIso: string;
  /** Message carried bulk/list headers (newsletter, marketing, automated). */
  bulk: boolean;
  accountEmail: string;
}

/** Open Gmail drafts. These must not count as sent outreach. */
export async function listGmailDraftMessageIds(
  accessToken: string,
  max = 200
): Promise<string[]> {
  const messages = await listMessageIds(accessToken, "in:drafts", max);
  return messages.map((message) => message.id);
}

export type GmailMessageLabelsResult =
  | { status: "ok"; labelIds: string[] }
  | { status: "missing" }
  | { status: "error"; message: string };

/**
 * Read labels for one message. 404 → missing (discarded draft / deleted).
 * Used to scrub Engaged Today when a draft autosave left an orphan touch.
 */
export async function getGmailMessageLabels(
  messageId: string,
  accessToken: string
): Promise<GmailMessageLabelsResult> {
  const id = messageId.trim();
  if (!id || !/^[a-zA-Z0-9]+$/.test(id)) {
    return { status: "error", message: "invalid message id" };
  }
  try {
    const res = await fetch(
      `${GMAIL_BASE}/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: "no-store",
      }
    );
    if (res.status === 404) return { status: "missing" };
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return {
        status: "error",
        message: `Gmail ${res.status}: ${txt.slice(0, 120)}`,
      };
    }
    const body = (await res.json()) as { labelIds?: string[] };
    return { status: "ok", labelIds: body.labelIds ?? [] };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

async function listMessageIds(
  access: string,
  query: string,
  max: number
): Promise<{ id: string; threadId: string }[]> {
  const out: { id: string; threadId: string }[] = [];
  let pageToken: string | undefined;
  const q = encodeURIComponent(query);
  while (out.length < max) {
    const pageSize = Math.min(100, max - out.length);
    let path = `/users/me/messages?maxResults=${pageSize}&q=${q}`;
    if (pageToken) path += `&pageToken=${encodeURIComponent(pageToken)}`;
    const list = await gmailFetch<GmailListResp>(path, access);
    if (list.messages?.length) out.push(...list.messages);
    pageToken = list.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

function pickInboundPerson(
  fromHeader: string,
  replyToHeader: string | undefined,
  senderHeader: string | undefined,
  subject: string | undefined
): { email: string; name?: string } | null {
  const from = parseFrom(fromHeader);
  const replyTo = parseFrom(replyToHeader);
  const sender = parseFrom(senderHeader);
  const invite =
    isCalendarProxyAddress(from.email) || isCalendarInviteSubject(subject);

  const candidates = invite
    ? [replyTo, sender, from]
    : [from, replyTo, sender];

  for (const person of candidates) {
    if (!person.email) continue;
    if (isCalendarProxyAddress(person.email)) continue;
    return {
      email: person.email.toLowerCase(),
      name: person.name || from.name,
    };
  }
  return null;
}
function splitAddresses(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Scan recent mail (both directions) and return the counterparties — the
 * non-me addresses on each message. Calendar invites use Reply-To so the
 * organizer, not calendar-notification@google.com, is the person.
 */
async function listCounterpartiesForToken(
  access: string,
  afterEpoch: number,
  max: number,
  accountEmail: string
): Promise<EmailCounterparty[]> {
  const messages = await listMessageIds(
    access,
    `-in:chats ${GMAIL_EXCLUDE_DRAFTS_QUERY} after:${afterEpoch}`,
    max
  );
  const detailed = await mapWithConcurrency(messages, 5, (m) =>
    gmailFetch<GmailMsgResp>(
      `/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=Reply-To&metadataHeaders=Sender&metadataHeaders=List-Unsubscribe&metadataHeaders=Precedence`,
      access
    )
  );
  const hydrated = await hydrateOutlookWraps(detailed, access);

  const out: EmailCounterparty[] = [];
  for (const d of hydrated) {
    const headers = d.payload?.headers ?? [];
    const get = (n: string) =>
      headers.find((h) => h.name.toLowerCase() === n.toLowerCase())?.value;
    const mapped = mapGmailMessage(d);
    const fromHeader = mapped.from ?? "";
    const subject = mapped.subject ?? undefined;
    const dateIso = messageCommunicationIso(mapped);
    const invite =
      isCalendarProxyAddress(parseFrom(fromHeader).email) ||
      isCalendarInviteSubject(subject);
    const bulk =
      !invite &&
      (Boolean(get("List-Unsubscribe")) ||
        /\b(bulk|list|auto_reply|junk)\b/i.test(get("Precedence") ?? ""));

    if (isFromMe(fromHeader)) {
      if (
        !shouldCountGmailMessageForTouch({
          labelIds: mapped.labelIds,
          fromMe: true,
        })
      ) {
        continue;
      }
      for (const raw of [
        ...splitAddresses(mapped.to),
        ...splitAddresses(mapped.cc),
      ]) {
        const p = parseFrom(raw);
        if (!p.email) continue;
        if (isMyOwnAddress(p.email)) continue;
        out.push({
          email: p.email.toLowerCase(),
          name: p.name,
          direction: "outbound",
          subject,
          dateIso,
          bulk,
          accountEmail,
        });
      }
    } else {
      if (
        !shouldCountGmailMessageForTouch({
          labelIds: mapped.labelIds,
          fromMe: false,
        })
      ) {
        continue;
      }
      const person = pickInboundPerson(
        fromHeader,
        mapped.from === get("From") ? get("Reply-To") : undefined,
        mapped.from === get("From") ? get("Sender") : undefined,
        subject
      );
      if (person?.email && !isMyOwnAddress(person.email)) {
        out.push({
          email: person.email,
          name: person.name,
          direction: "inbound",
          subject,
          dateIso,
          bulk,
          accountEmail,
        });
      }
    }
  }
  return out;
}

export async function listRecentCounterparties(opts?: {
  sinceIso?: string;
  max?: number;
}): Promise<IntegrationResult<EmailCounterparty[]>> {
  const tokens = await listGoogleAccessTokens();
  if (!tokens.length) return emptyResult([], false);

  try {
    const since = opts?.sinceIso
      ? new Date(opts.sinceIso)
      : new Date(Date.now() - 30 * 86_400_000);
    const afterEpoch = Math.floor(since.getTime() / 1000);
    const max = opts?.max ?? 250;
    const out: EmailCounterparty[] = [];
    const errors: string[] = [];
    for (const { token, accountEmail } of tokens) {
      try {
        out.push(
          ...(await listCounterpartiesForToken(
            token,
            afterEpoch,
            max,
            accountEmail
          ))
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[gmail] counterparty scan failed (${accountEmail}):`, err);
        errors.push(`${accountEmail}: ${msg}`);
      }
    }
    if (!out.length && errors.length) {
      return emptyResult([], true, errors.join(" · "));
    }
    return emptyResult(out, true);
  } catch (err) {
    console.error("[gmail] counterparty scan failed:", err);
    return emptyResult([], true, err instanceof Error ? err.message : String(err));
  }
}

export const SENT_FOLLOWUP_SCAN_MAX = 1000;
export const MEETING_FOLLOWUP_SENT_SCAN_MAX = 1000;

/**
 * Sent mail from every connected Google mailbox (Advisors + personal).
 * Newest messages, one hit per thread per account, for the follow-up list.
 */
export async function listGoogleSentMailHits(opts?: {
  daysBack?: number;
  max?: number;
}): Promise<IntegrationResult<SentMailHit[]>> {
  const tokens = await listGoogleAccessTokens();
  if (!tokens.length) return emptyResult([], false);

  const daysBack = opts?.daysBack ?? 90;
  const max = opts?.max ?? SENT_FOLLOWUP_SCAN_MAX;
  const after = gmailAfterSlashDate(daysBack);
  const hits: SentMailHit[] = [];
  const errors: string[] = [];

  for (const { token, accountEmail } of tokens) {
    try {
      const messages = await listMessageIds(
        token,
        `${GMAIL_SENT_MAIL_QUERY} after:${after}`,
        max
      );
      const detailed = await mapWithConcurrency(messages, 4, (m) =>
        gmailFetch<GmailMsgResp>(
          `/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=Message-ID`,
          token
        )
      );
      for (const message of detailed) {
        const mapped = mapGmailMessage(message);
        const qualified = qualifySentMessage({
          labelIds: mapped.labelIds ?? [],
          subject: mapped.subject,
          to: mapped.to,
          cc: mapped.cc,
        });
        if (!qualified.ok) continue;
        hits.push({
          threadId: mapped.threadId,
          messageId: mapped.id,
          subject: (mapped.subject ?? "").trim() || "(no subject)",
          sentAt: messageCommunicationIso(mapped),
          snippet: (mapped.snippet ?? "").replace(/\s+/g, " ").trim().slice(0, 240),
          toLine: qualified.toLine,
          recipients: qualified.recipients,
          accountEmail,
          rfc822MessageId: mapped.rfc822MessageId ?? null,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[gmail] sent follow-up scan failed (${accountEmail}):`, err);
      errors.push(`${accountEmail}: ${msg}`);
    }
  }

  if (!hits.length && errors.length) {
    return emptyResult([], true, errors.join(" · "));
  }
  return emptyResult(
    latestHitPerThread(hits),
    true,
    errors.length ? errors.join(" · ") : undefined
  );
}

/** @deprecated Prefer listGoogleSentMailHits — kept for call-site compatibility. */
export async function listAdvisorsSentMail(opts?: {
  daysBack?: number;
  max?: number;
}): Promise<IntegrationResult<SentMailHit[]>> {
  return listGoogleSentMailHits(opts);
}

/**
 * Outbound recipient touches from every connected Google mailbox.
 * Used to clear calendar meeting follow-ups once Jason emailed an attendee.
 */
export async function listSentRecipientTouches(opts?: {
  daysBack?: number;
  max?: number;
}): Promise<IntegrationResult<SentRecipientTouch[]>> {
  const tokens = await listGoogleAccessTokens();
  if (!tokens.length) return emptyResult([], false);

  const daysBack = opts?.daysBack ?? 30;
  const max = opts?.max ?? MEETING_FOLLOWUP_SENT_SCAN_MAX;
  const after = gmailAfterSlashDate(daysBack);
  const touches: SentRecipientTouch[] = [];
  const errors: string[] = [];

  for (const { token, accountEmail } of tokens) {
    try {
      const messages = await listMessageIds(
        token,
        `${GMAIL_SENT_MAIL_QUERY} after:${after}`,
        max
      );
      const detailed = await mapWithConcurrency(messages, 4, (m) =>
        gmailFetch<GmailMsgResp>(
          `/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=Date`,
          token
        )
      );
      for (const message of detailed) {
        const mapped = mapGmailMessage(message);
        const qualified = qualifySentMessage({
          labelIds: mapped.labelIds ?? [],
          subject: mapped.subject,
          to: mapped.to,
          cc: mapped.cc,
        });
        if (!qualified.ok) continue;
        const sentAt = messageCommunicationIso(mapped);
        for (const recipient of qualified.recipients) {
          touches.push({ email: recipient.email, sentAt });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[gmail] sent recipient scan failed for ${accountEmail}:`, err);
      errors.push(`${accountEmail}: ${msg}`);
    }
  }

  if (!touches.length && errors.length) {
    return emptyResult([], true, errors.join(" · "));
  }
  return emptyResult(touches, true, errors.length ? errors.join(" · ") : undefined);
}

export async function listGmailLabels(
  accessToken?: string
): Promise<GmailLabel[]> {
  const access = await getAccessToken(accessToken);
  if (!access) return [];
  try {
    const res = await gmailFetch<{ labels?: GmailLabel[] }>(
      "/users/me/labels",
      access
    );
    return res.labels ?? [];
  } catch (err) {
    console.error("[gmail] list labels failed:", err);
    return [];
  }
}

export async function listGmailMessages({
  query,
  labelIds,
  max = 100,
  accessToken,
}: {
  query?: string;
  labelIds?: string[];
  max?: number;
  accessToken?: string;
}): Promise<{ id: string; threadId: string }[]> {
  const access = await getAccessToken(accessToken);
  if (!access) return [];
  const out: { id: string; threadId: string }[] = [];
  let pageToken: string | undefined;
  const q = query ? `&q=${encodeURIComponent(query)}` : "";
  const labels = (labelIds ?? [])
    .map((id) => `&labelIds=${encodeURIComponent(id)}`)
    .join("");
  try {
    while (out.length < max) {
      const pageSize = Math.min(100, max - out.length);
      let path = `/users/me/messages?maxResults=${pageSize}${q}${labels}`;
      if (pageToken) path += `&pageToken=${encodeURIComponent(pageToken)}`;
      const list = await gmailFetch<GmailListResp>(path, access);
      if (list.messages?.length) out.push(...list.messages);
      pageToken = list.nextPageToken;
      if (!pageToken) break;
    }
    return out;
  } catch (err) {
    console.error("[gmail] message list failed:", err);
    return out;
  }
}

export async function getGmailMessagesFull(
  ids: string[],
  accessToken?: string
): Promise<GmailThreadMessage[]> {
  const access = await getAccessToken(accessToken);
  if (!access || ids.length === 0) return [];
  const detailed = await mapWithConcurrency(ids, 4, (id) =>
    gmailFetch<GmailMsgResp>(`/users/me/messages/${id}?format=full`, access)
  );
  return detailed.map(mapGmailMessage);
}

/** Sent-mail sync reads this many Gmail pages. 100 threads a page covers a busy 90-day window. */
export const GMAIL_SENT_SEARCH_PAGES = 20;

export async function searchGmailThreads({
  query,
  pageSize = 5,
  maxPages = 1,
  accessToken,
}: {
  query: string;
  pageSize?: number;
  /** 1 keeps the old one-page search. Sync passes a higher cap and reads every page. */
  maxPages?: number;
  accessToken?: string;
}): Promise<GmailThread[]> {
  const found = await searchGmailThreadPages({
    query,
    pageSize,
    maxPages,
    accessToken,
  });
  return found.threads;
}

export async function searchGmailThreadPages({
  query,
  pageSize = 5,
  maxPages = 1,
  accessToken,
}: {
  query: string;
  pageSize?: number;
  maxPages?: number;
  accessToken?: string;
}): Promise<{ threads: GmailThread[]; truncated: boolean }> {
  const access = await getAccessToken(accessToken);
  if (!access) return { threads: [], truncated: false };

  try {
    const q = encodeURIComponent(query);
    return await collectGmailThreadPages<GmailThread>({
      maxPages,
      fetchPage: (pageToken) => {
        const page = pageToken
          ? `&pageToken=${encodeURIComponent(pageToken)}`
          : "";
        return gmailFetch<GmailThreadsListResp>(
          `/users/me/threads?maxResults=${pageSize}&q=${q}${page}`,
          access
        );
      },
    });
  } catch (err) {
    console.error("[gmail] thread search failed:", err);
    return { threads: [], truncated: false };
  }
}

function gmailParticipantQuery(input: ParticipantSearch): string {
  const parts: string[] = [];
  for (const address of input.addresses.slice(0, 8)) {
    parts.push(`from:${address}`, `to:${address}`, `cc:${address}`);
  }
  for (const domain of input.domains.slice(0, 4)) {
    parts.push(`from:${domain}`, `to:${domain}`);
  }
  const after = etYmd(input.since).replace(/-/g, "/");
  return `(${parts.join(" OR ")}) after:${after} -in:spam -in:trash`;
}

function participantAddresses(value: string): string[] {
  return (value.toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) ?? []).filter(
    (email, index, list) => list.indexOf(email) === index
  );
}

/** Threads from the last window that include these people or their domains. */
export async function searchThreadsByParticipants(
  input: ParticipantSearch
): Promise<ParticipantMailThread[]> {
  if (!input.addresses.length && !input.domains.length) return [];
  const tokens = await listGoogleAccessTokens();
  if (!tokens.length) return [];
  const query = gmailParticipantQuery(input);
  const seen = new Set<string>();
  const threads: ParticipantMailThread[] = [];
  for (const account of tokens) {
    const found = await searchGmailThreads({
      query,
      pageSize: 8,
      accessToken: account.token,
    });
    for (const item of found) {
      if (seen.has(item.id) || threads.length >= 5) continue;
      seen.add(item.id);
      const full = await getGmailThread(item.id, account.token);
      if (!full?.messages.length) continue;
      const messages = full.messages.map((message) => ({
        from: message.from ?? "",
        to: message.to ?? "",
        cc: message.cc ?? "",
        date: messageCommunicationIso(message),
        text: (message.plaintextBody || message.snippet || "").trim(),
      }));
      const participants = [
        ...new Set(messages.flatMap((message) => participantAddresses(`${message.from} ${message.to} ${message.cc}`))),
      ];
      threads.push({
        id: full.id,
        subject: full.messages[0]?.subject ?? null,
        participants,
        messages,
      });
    }
  }
  return threads;
}

export async function getGmailThread(
  threadId: string,
  accessToken?: string
): Promise<GmailThreadFull | null> {
  const access = await getAccessToken(accessToken);
  if (!access) return null;

  try {
    const thread = await gmailFetch<GmailThreadResp>(
      `/users/me/threads/${threadId}?format=full`,
      access
    );
    return {
      id: thread.id,
      messages: (thread.messages ?? []).map(mapGmailMessage),
    };
  } catch (err) {
    console.error("[gmail] thread fetch failed:", err);
    return null;
  }
}

/** Load a thread from the mailbox that owns it (Advisors vs personal). */
export async function getGmailThreadForAccount(
  threadId: string,
  accountEmail: string
): Promise<GmailThreadFull | null> {
  const want = accountEmail.trim().toLowerCase();
  const tokens = await listGoogleAccessTokens();
  const match = tokens.find((t) => t.accountEmail.toLowerCase() === want);
  if (match) return getGmailThread(threadId, match.token);
  return getGmailThread(threadId);
}

/**
 * Resolve a Gmail permalink id (thread *or* message) to a stable thread URL
 * plus, when possible, the actual job-listing URL inside the alert email.
 * Brief publishers often paste a message id into `#all/<id>`; that opens the
 * inbox instead of the conversation — we canonicalize to the thread id.
 */
export async function resolveJobAlertFromGmail(
  sourceId: string
): Promise<ResolvedJobAlertLink> {
  const empty: ResolvedJobAlertLink = {
    sourceId,
    threadId: null,
    gmailUrl: null,
    jobUrl: null,
  };
  const id = sourceId.trim();
  if (!id) return empty;

  let thread = await getGmailThread(id);
  if (!thread) {
    const tokens = await listGoogleAccessTokens();
    if (!tokens.length) return empty;
    try {
      let msg: GmailMsgResp | null = null;
      let tokenUsed: string | undefined;
      for (const { token } of tokens) {
        try {
          msg = await gmailFetch<GmailMsgResp>(
            `/users/me/messages/${id}?format=full`,
            token
          );
          tokenUsed = token;
          break;
        } catch {
          // Message id is mailbox-local — try the other account.
        }
      }
      if (msg?.threadId) {
        thread = await getGmailThread(msg.threadId, tokenUsed);
        if (!thread) {
          // Message exists but thread fetch failed — still use message body.
          const mapped = mapGmailMessage(msg);
          const jobUrl = pickJobListingUrl(
            mapped.plaintextBody,
            mapped.htmlBody,
            mapped.snippet
          );
          return {
            sourceId: id,
            threadId: msg.threadId,
            gmailUrl: gmailThreadUrl(msg.threadId),
            jobUrl,
          };
        }
      }
    } catch (err) {
      console.warn("[gmail] message resolve failed:", id, err);
      return empty;
    }
  }

  if (!thread) return empty;

  const bodies = thread.messages.flatMap((m) => [
    m.plaintextBody,
    m.htmlBody,
    m.snippet,
  ]);
  const jobUrl = pickJobListingUrl(...bodies);
  return {
    sourceId: id,
    threadId: thread.id,
    gmailUrl: gmailThreadUrl(thread.id),
    jobUrl,
  };
}

function headerValue(message: GmailMsgResp, name: string): string | undefined {
  return message.payload?.headers?.find(
    (header) => header.name.toLowerCase() === name.toLowerCase()
  )?.value;
}

/** Fetch full MIME for Outlook wraps so unwrap can read the original headers. */
async function hydrateOutlookWraps(
  messages: GmailMsgResp[],
  access: string
): Promise<GmailMsgResp[]> {
  const out = messages.slice();
  const wrapIdx: number[] = [];
  for (let i = 0; i < out.length; i++) {
    if (
      looksLikeOutlookWrap({
        from: headerValue(out[i], "From"),
        replyTo: headerValue(out[i], "Reply-To"),
        subject: headerValue(out[i], "Subject"),
      })
    ) {
      wrapIdx.push(i);
    }
  }
  if (!wrapIdx.length) return out;
  const fulls = await mapWithConcurrency(wrapIdx, 4, (i) =>
    gmailFetch<GmailMsgResp>(
      `/users/me/messages/${out[i].id}?format=full`,
      access
    )
  );
  for (let k = 0; k < wrapIdx.length; k++) out[wrapIdx[k]] = fulls[k];
  return out;
}

/** Prefer RFC Date / unwrapped original Sent over Gmail internalDate (sync time). */
export function messageCommunicationTimeMs(msg: GmailThreadMessage): number {
  if (msg.date) {
    const fromHeader = new Date(msg.date).getTime();
    if (Number.isFinite(fromHeader)) return fromHeader;
  }
  if (msg.internalDate) return msg.internalDate;
  return Date.now();
}

export function messageCommunicationIso(msg: GmailThreadMessage): string {
  return new Date(messageCommunicationTimeMs(msg)).toISOString();
}

function mapGmailMessage(message: GmailMsgResp): GmailThreadMessage {
  const get = (name: string) => headerValue(message, name);
  const internalDate = message.internalDate ? Number(message.internalDate) : undefined;

  const mapped: GmailThreadMessage = {
    id: message.id,
    threadId: message.threadId,
    from: get("From"),
    to: get("To"),
    cc: get("Cc"),
    subject: get("Subject"),
    date: get("Date"),
    snippet: message.snippet,
    plaintextBody: extractMimePart(message.payload, "text/plain"),
    htmlBody: extractMimePart(message.payload, "text/html"),
    rfc822MessageId: get("Message-ID") ?? get("Message-Id") ?? undefined,
    internalDate: Number.isFinite(internalDate) ? internalDate : undefined,
    labelIds: message.labelIds,
  };

  const unwrapped = unwrapOutlookForward({
    from: mapped.from,
    replyTo: get("Reply-To"),
    to: mapped.to,
    cc: mapped.cc,
    subject: mapped.subject,
    plaintextBody: mapped.plaintextBody,
    htmlBody: mapped.htmlBody,
  });
  if (!unwrapped) return mapped;

  const originalDate = parseForwardedMailDate(unwrapped.date);
  const communicationDate = originalDate?.toISOString() ?? mapped.date;

  return {
    ...mapped,
    from: unwrapped.from,
    to: unwrapped.to ?? mapped.to,
    cc: unwrapped.cc ?? mapped.cc,
    subject: unwrapped.subject ?? mapped.subject,
    date: communicationDate,
    internalDate: originalDate?.getTime() ?? mapped.internalDate,
    plaintextBody: unwrapped.body || mapped.plaintextBody,
  };
}

function extractMimePart(
  payload: GmailPayload | undefined,
  mimeType: string
): string {
  if (!payload) return "";
  if (payload.mimeType === mimeType && payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }
  for (const part of payload.parts ?? []) {
    const text = extractMimePart(part, mimeType);
    if (text) return text;
  }
  // Some alerts are a single HTML part with no multipart wrapper.
  if (
    mimeType === "text/html" &&
    payload.mimeType?.startsWith("text/") &&
    payload.body?.data &&
    !payload.parts?.length
  ) {
    return decodeBase64Url(payload.body.data);
  }
  return "";
}

function decodeBase64Url(value: string) {
  return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

function encodeBase64Url(value: string): string {
  return Buffer.from(value, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * Send a plain-text email from the connected Google account.
 * Needs the gmail.send scope (reconnect Advisors Google in Settings after deploy).
 */
export async function sendGmailMessage(input: {
  accessToken: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  /** When set, sends multipart/alternative with this HTML part. */
  htmlBody?: string;
  threadId?: string | null;
  inReplyTo?: string | null;
}): Promise<
  | { ok: true; id: string }
  | { ok: false; error: string; needsReconnect?: boolean }
> {
  const raw = encodeBase64Url(
    input.htmlBody
      ? buildHtmlRawMessage({
          to: input.to,
          cc: input.cc,
          bcc: input.bcc,
          subject: input.subject,
          body: input.body,
          htmlBody: input.htmlBody,
          inReplyTo: input.inReplyTo,
        })
      : buildPlainTextRawMessage(input)
  );
  const payload: { raw: string; threadId?: string } = { raw };
  if (input.threadId) payload.threadId = input.threadId;

  const res = await fetch(`${GMAIL_BASE}/users/me/messages/send`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    const needsReconnect =
      res.status === 401 ||
      res.status === 403 ||
      /insufficient|insufficientPermissions|Mail service not enabled/i.test(txt);
    return {
      ok: false,
      needsReconnect,
      error: needsReconnect
        ? "Reconnect Advisors Google in Settings and allow Gmail send."
        : `Gmail send ${res.status}: ${txt.slice(0, 180)}`,
    };
  }
  const json = (await res.json()) as { id?: string };
  if (!json.id) return { ok: false, error: "Gmail send response had no id." };
  return { ok: true, id: json.id };
}

/**
 * Save a reply in Gmail Drafts. Needs gmail.compose. When the connection
 * cannot write drafts, the caller opens a prefilled compose window instead.
 */
export async function createGmailDraft(input: {
  accessToken: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  threadId?: string | null;
  inReplyTo?: string | null;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const raw = encodeBase64Url(buildPlainTextRawMessage(input));
  const payload: { message: { raw: string; threadId?: string } } = {
    message: { raw },
  };
  if (input.threadId) payload.message.threadId = input.threadId;

  const res = await fetch(`${GMAIL_BASE}/users/me/drafts`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    return { ok: false, error: `Gmail draft ${res.status}: ${txt.slice(0, 180)}` };
  }
  const json = (await res.json()) as { id?: string };
  if (!json.id) return { ok: false, error: "Gmail draft response had no id." };
  return { ok: true, id: json.id };
}

type GmailFilePart = {
  filename?: string;
  mimeType?: string;
  headers?: { name?: string; value?: string }[];
  body?: { attachmentId?: string; data?: string; size?: number };
  parts?: GmailFilePart[];
};

function partFilename(part: GmailFilePart): string {
  const named = part.filename?.trim();
  if (named) return named;
  const disposition =
    part.headers?.find((header) => header.name?.toLowerCase() === "content-disposition")?.value ??
    "";
  const match = disposition.match(/filename\*=UTF-8''([^;]+)|filename="([^"]+)"|filename=([^;]+)/i);
  const raw = (match?.[1] || match?.[2] || match?.[3] || "").trim();
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function resumeScore(part: GmailFilePart): number {
  const name = partFilename(part).toLowerCase();
  const mime = (part.mimeType ?? "").toLowerCase();
  if (mime === "application/pdf" || name.endsWith(".pdf")) return 3;
  if (name.endsWith(".docx") || name.endsWith(".doc") || mime.includes("word")) return 2;
  return 1;
}

export async function downloadGmailResume(
  accessToken: string,
  messageId: string,
  nameHint?: string | null
): Promise<{ filename: string; bytes: Buffer } | null> {
  const files = await downloadGmailWordOrPdfAttachments(accessToken, messageId);
  if (!files.length) return null;
  const needle = lastNameNeedle(nameHint);
  const ranked = [...files].sort((a, b) => {
    const aName = a.filename.toLowerCase();
    const bName = b.filename.toLowerCase();
    const aScore =
      (aName.endsWith(".pdf") ? 3 : aName.endsWith(".docx") || aName.endsWith(".doc") ? 2 : 1) +
      (needle && aName.includes(needle) ? 10 : 0) +
      (/resume|cv\b/i.test(aName) ? 5 : 0);
    const bScore =
      (bName.endsWith(".pdf") ? 3 : bName.endsWith(".docx") || bName.endsWith(".doc") ? 2 : 1) +
      (needle && bName.includes(needle) ? 10 : 0) +
      (/resume|cv\b/i.test(bName) ? 5 : 0);
    return bScore - aScore;
  });
  return ranked[0] ?? null;
}

/** Every Word or PDF attachment on the message. */
export async function downloadGmailWordOrPdfAttachments(
  accessToken: string,
  messageId: string
): Promise<Array<{ filename: string; bytes: Buffer }>> {
  const message = await gmailFetch<GmailMsgResp & { payload?: GmailFilePart }>(
    `/users/me/messages/${encodeURIComponent(messageId)}?format=full`,
    accessToken
  );
  const parts = collectResumeParts(message.payload).filter((part) => {
    const name = partFilename(part).toLowerCase();
    const mime = (part.mimeType ?? "").toLowerCase();
    return (
      name.endsWith(".pdf") ||
      name.endsWith(".docx") ||
      name.endsWith(".doc") ||
      mime === "application/pdf" ||
      mime === "application/msword" ||
      mime.includes("word")
    );
  });
  const out: Array<{ filename: string; bytes: Buffer }> = [];
  for (const part of parts) {
    const filename = partFilename(part) || "document.pdf";
    if (part.body?.data) {
      out.push({
        filename,
        bytes: Buffer.from(part.body.data.replace(/-/g, "+").replace(/_/g, "/"), "base64"),
      });
      continue;
    }
    if (!part.body?.attachmentId) continue;
    const file = await gmailFetch<{ data?: string }>(
      `/users/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(part.body.attachmentId)}`,
      accessToken
    );
    if (!file.data) continue;
    out.push({
      filename,
      bytes: Buffer.from(file.data.replace(/-/g, "+").replace(/_/g, "/"), "base64"),
    });
  }
  return out;
}

function isSkippedAttachment(filename: string, mime: string): boolean {
  const name = filename.toLowerCase();
  if (mime.startsWith("image/") || mime.startsWith("text/") || mime.startsWith("multipart/")) {
    return true;
  }
  if (name.endsWith(".ics") || name.endsWith(".vcf") || mime.includes("calendar")) return true;
  if (/^(image\d+|logo|signature|icon)/.test(name)) return true;
  return false;
}

function collectResumeParts(part: GmailFilePart | undefined): GmailFilePart[] {
  if (!part) return [];
  const out: GmailFilePart[] = [];
  const filename = partFilename(part);
  const mime = (part.mimeType ?? "").toLowerCase();
  const namedFile = Boolean(filename) && !isSkippedAttachment(filename, mime);
  const resumeMime =
    mime === "application/pdf" || mime === "application/msword" || mime.includes("word");
  if ((namedFile || resumeMime) && (filename || part.body?.attachmentId || part.body?.data)) {
    out.push(filename && filename !== part.filename ? { ...part, filename } : part);
  }
  for (const child of part.parts ?? []) {
    out.push(...collectResumeParts(child));
  }
  return out;
}

function pickResumePart(
  parts: GmailFilePart[],
  nameHint?: string | null
): GmailFilePart | null {
  if (!parts.length) return null;
  const ranked = [...parts].sort((a, b) => resumeScore(b) - resumeScore(a));
  const needle = lastNameNeedle(nameHint);
  if (needle) {
    const hit = ranked.find((part) => partFilename(part).toLowerCase().includes(needle));
    if (hit) return hit;
  }
  return ranked[0] ?? null;
}

function lastNameNeedle(nameHint?: string | null): string | null {
  const parts = (nameHint ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1]?.toLowerCase() ?? "";
  return last.length >= 3 ? last : null;
}
