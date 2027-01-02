"use server";

import { revalidatePath } from "next/cache";
import {
  GMAIL_SENT_SEARCH_PAGES,
  searchGmailThreadPages,
  getGmailThread,
  listGmailDraftMessageIds,
} from "@/lib/integrations/gmail";
import {
  GMAIL_EXCLUDE_DRAFTS_QUERY,
  GMAIL_SENT_MAIL_QUERY,
  isGmailDraftMessage,
  shouldCountGmailMessageForTouch,
} from "@/lib/integrations/gmail-labels";
import { gmailThreadUrl } from "@/lib/integrations/gmail-links";
import { OUTLOOK_WRAP_EMAIL } from "@/lib/integrations/unwrap-forwarded-mail";
import {
  listOutlookDraftMessageIds,
  listOutlookMessages,
} from "@/lib/integrations/outlook";
import {
  getOutlookAccountAccess,
  getOutlookConnectionStatus,
} from "@/lib/integrations/outlook-tokens";
import {
  outlookTouchExternalId,
  shouldCountOutlookMessage,
} from "@/lib/integrations/outlook-mail";
import {
  calendarEventGuests,
  fetchAccountCalendarEvents,
  fetchAllPersonalCalendarEvents,
} from "@/lib/integrations/google-calendar";
import {
  GOOGLE_GMAIL,
  listGoogleAccountAccess,
} from "@/lib/integrations/google-tokens";
import {
  matchCalendarEventToContacts,
  resolveBeeperPeer,
} from "@/lib/outreach/calendar-matching";
import {
  upsertCandidateSightings,
  type CandidateSighting,
} from "@/lib/outreach/candidate-capture";
import {
  isUsablePhone,
  looksLikeEmail,
} from "@/lib/outreach/contact-lookup";
import { createServiceRoleClient } from "@/lib/supabase/server";
import {
  beeperCandidateIdentity,
  buildContactLookup,
  canonicalEmail,
  extractEmail,
  isFromMe,
  isMyOwnAddress,
  normalizePhone,
  type ContactLookupRow,
} from "@/lib/outreach/email-matching";
import {
  insertContactTouches,
  purgeUnsentGmailTouches,
  purgeUnsentOutlookTouches,
  recordSyncState,
  type ContactTouchInput,
  type InsertTouchesResult,
} from "@/lib/outreach/touch-capture";
import {
  upsertMeetingsFromCalendar,
  type CalendarMeetingUpsert,
} from "@/lib/outreach/meeting-capture";
import {
  BEEPER_UNAVAILABLE_MESSAGE,
  BeeperApiError,
  BeeperUnavailableError,
  fetchBeeperTouchCandidates,
  fetchBeeperTouchCandidatesForContact,
  isBeeperConfigured,
} from "@/lib/integrations/beeper";
import {
  beeperSyncDeadlines,
  beeperSyncPastDeadline,
} from "@/lib/integrations/beeper-health";
import { hasFullPersonName } from "@/lib/outreach/beeper-match";
import { etEndOfWorkWeekYmd, gmailAfterSlashDate } from "@/lib/dates";
import {
  ingestWeeklyProvocationsFromGmail,
  ingestWeeklyProvocationsFromOutlook,
} from "@/lib/post-master/weekly-provocation/scan";

// ---------------------------------------------------------------------------
// Email write-back — when a sync matches a contact (typically by NAME, e.g. a
// spreadsheet-imported contact with no email on file) using an address that
// isn't yet on the contact, record it so we can attach it. This binds future
// email/calendar activity to that same canonical contact instead of drifting
// onto a duplicate, and stops the Suggested-Contacts scan from re-suggesting.
// ---------------------------------------------------------------------------

type EnrichMap = Map<string, { existing: string[]; adds: string[] }>;

function recordEnrich(
  enrich: EnrichMap,
  contact: ContactLookupRow,
  rawEmail: string
): void {
  const email = extractEmail(rawEmail);
  if (!email || isMyOwnAddress(email)) return;
  const canon = canonicalEmail(email);
  if (contact.emails.some((e) => canonicalEmail(e) === canon)) return;
  const cur = enrich.get(contact.id) ?? { existing: contact.emails, adds: [] };
  if (!cur.adds.some((a) => canonicalEmail(a) === canon)) cur.adds.push(email);
  enrich.set(contact.id, cur);
}

function mergeEmails(existing: string[], adds: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of [...existing, ...adds]) {
    if (!e) continue;
    const key = canonicalEmail(e);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

async function applyPhoneEnrichments(
  phones: Map<string, string>,
  contactsById?: Map<string, ContactLookupRow>
): Promise<void> {
  if (!phones.size) return;
  const sb = createServiceRoleClient();
  for (const [contactId, phone] of phones) {
    if (!normalizePhone(phone)) continue;
    const existing = contactsById?.get(contactId);
    // Skip when the People card already has a real number.
    if (existing && isUsablePhone(existing.phone)) continue;
    const patch: { phone: string; emails?: string[] } = { phone };
    if (existing && looksLikeEmail(existing.phone)) {
      const emails = [...(existing.emails ?? [])];
      const email = existing.phone!.trim();
      if (!emails.some((e) => e.toLowerCase() === email.toLowerCase())) {
        emails.push(email);
      }
      patch.emails = emails;
    }
    const q = sb.from("contacts").update(patch).eq("id", contactId);
    // Only fill null phones, OR replace email-as-phone junk.
    const filtered = existing && looksLikeEmail(existing.phone)
      ? q
      : q.is("phone", null);
    await filtered.then(
      () => undefined,
      (err) => console.error("[outreach-sync.phoneEnrich]", err)
    );
  }
}

function appendBeeperTouch(
  contact: ContactLookupRow,
  c: {
    messageId: string;
    chatId: string;
    timestamp: string;
    text: string | null;
    network: string | null;
    chatTitle: string | null;
    peer: { name: string | null; phone: string | null };
    direction: "outbound" | "inbound";
  },
  touches: ContactTouchInput[],
  phones: Map<string, string>
): void {
  if (!isUsablePhone(contact.phone) && c.peer.phone && normalizePhone(c.peer.phone)) {
    phones.set(contact.id, c.peer.phone);
  }
  const network = c.network ? ` via ${c.network}` : "";
  const preview = oneLine(c.text);
  touches.push({
    contact_id: contact.id,
    channel: "text",
    direction: c.direction,
    touched_at: c.timestamp,
    source: "beeper",
    external_id: `beeper:${c.chatId}:${c.messageId}`,
    brief: preview
      ? `${c.direction === "outbound" ? "Sent" : "Received"} text${network}: ${preview}`
      : `${c.direction === "outbound" ? "Sent" : "Received"} message${network}`,
    subject: c.chatTitle || c.peer.name || "Beeper chat",
    thread_url: null,
    objective_achieved: "neutral",
  });
}

async function loadDueContactsForBeeperNameLookup(
  lookup: { rows: ContactLookupRow[] },
  alreadyMatched: Set<string>
): Promise<ContactLookupRow[]> {
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("contacts")
    .select("id")
    // Due this week, not only already past due. Extra Beeper lookup used
    // to skip people like Jeremy (next touch Thursday while today is Tuesday).
    .lte("next_touch_date", etEndOfWorkWeekYmd())
    .order("next_touch_date", { ascending: true })
    .limit(80);
  const byId = new Map(lookup.rows.map((row) => [row.id, row]));
  const withPhone: ContactLookupRow[] = [];
  const nameOnly: ContactLookupRow[] = [];
  const seen = new Set<string>();
  for (const row of data ?? []) {
    if (alreadyMatched.has(row.id) || seen.has(row.id)) continue;
    const contact = byId.get(row.id);
    if (!contact) continue;
    const hasPhone = Boolean(normalizePhone(contact.phone));
    if (!hasPhone && !hasFullPersonName(contact.name)) continue;
    seen.add(contact.id);
    if (hasPhone) withPhone.push(contact);
    else nameOnly.push(contact);
  }

  // Manual log of a text takes someone off the overdue list. Keep searching
  // People-card numbers that still have zero Beeper history (Jeff after the
  // 20:24 manual log).
  const { data: phoneRows } = await sb
    .from("contacts")
    .select("id, phone")
    .not("phone", "is", null)
    .order("updated_at", { ascending: false })
    .limit(250);
  const phoneIds = (phoneRows ?? [])
    .filter(
      (row) =>
        normalizePhone(row.phone as string | null) &&
        !alreadyMatched.has(row.id) &&
        !seen.has(row.id)
    )
    .map((row) => row.id as string)
    .slice(0, 80);
  if (phoneIds.length) {
    const { data: beeperTouched } = await sb
      .from("contact_touches")
      .select("contact_id")
      .eq("source", "beeper")
      .in("contact_id", phoneIds);
    const hasBeeper = new Set(
      (beeperTouched ?? []).map((row) => row.contact_id as string)
    );
    let backfill = 0;
    for (const id of phoneIds) {
      if (hasBeeper.has(id)) continue;
      const contact = byId.get(id);
      if (!contact) continue;
      seen.add(id);
      withPhone.push(contact);
      backfill += 1;
      if (backfill >= 15) break;
    }
  }

  if (error && !withPhone.length && !nameOnly.length) return [];
  return [...withPhone, ...nameOnly];
}

async function applyEmailEnrichments(enrich: EnrichMap): Promise<void> {
  if (!enrich.size) return;
  const sb = createServiceRoleClient();
  for (const [contactId, { existing, adds }] of enrich) {
    if (!adds.length) continue;
    await sb
      .from("contacts")
      .update({ emails: mergeEmails(existing, adds) })
      .eq("id", contactId)
      .then(
        () => undefined,
        (err) => console.error("[outreach-sync.emailEnrich]", err)
      );
  }
}

export type SyncResultSource = "gmail" | "gcal" | "beeper" | "outlook";

export interface SyncResult {
  ok: boolean;
  source: SyncResultSource;
  matched: number;
  inserted: number;
  duplicates: number;
  cadenceUpdates: number;
  skipped: number;
  error?: string;
  /** Soft skip — Beeper Desktop closed / unreachable / not configured. */
  unavailable?: boolean;
  /** Unknown people staged onto Suggested this run. */
  candidatesStaged?: number;
  /** One mailbox failed while others still synced. */
  warnings?: string[];
  /** Weekly Provocation emails filed during this sync. */
  weeklyProvocations?: number;
}

export interface SyncAllResult {
  ok: boolean;
  ranAt: string;
  gmail: SyncResult | null;
  gcal: SyncResult | null;
  beeper: SyncResult | null;
  outlook: SyncResult | null;
}

// ---------------------------------------------------------------------------
// Gmail sync — captures outbound emails from the last `daysBack` days.
// ---------------------------------------------------------------------------

function splitRecipientHeaders(...headers: (string | undefined)[]): string[] {
  const out: string[] = [];
  for (const header of headers) {
    if (!header) continue;
    for (const part of header.split(",")) {
      const trimmed = part.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

export async function syncOutreachFromGmail(opts?: {
  daysBack?: number;
  runId?: string;
  /** When set, only sync this mailbox (for per-account progress UI). */
  accountEmail?: string;
}): Promise<SyncResult> {
  const daysBack = Math.max(1, Math.min(90, opts?.daysBack ?? 7));
  const log = (payload: Record<string, unknown>) =>
    recordSyncState("gmail", payload, opts?.runId);

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return errorResult("gmail", "Supabase service role is not configured.");
  }
  const allMailboxes = await listGoogleAccountAccess();
  const wanted = opts?.accountEmail?.trim().toLowerCase();
  const mailboxTokens = wanted
    ? allMailboxes.filter((m) => m.accountEmail.toLowerCase() === wanted)
    : allMailboxes;
  if (!mailboxTokens.length) {
    const msg = wanted
      ? `${opts?.accountEmail}: not connected.`
      : "Gmail is not connected.";
    await log({
      ok: false,
      error: msg,
      accountEmail: opts?.accountEmail,
    });
    return errorResult("gmail", msg);
  }

  const lookup = await buildContactLookup();
  const afterDate = gmailAfterSlashDate(daysBack);
  const unsentGmailIds = new Set<string>();
  const enrich: EnrichMap = new Map();
  const combined = emptyInsertResult();
  let matchedTotal = 0;
  let skippedTotal = 0;
  let stagedTotal = 0;
  let provocationInserted = 0;
  const provocationWarnings: string[] = [];
  const scanWarnings: string[] = [];
  const mailboxErrors: string[] = [];
  const mailboxReports: Array<Record<string, unknown>> = [];

  for (const { provider, token, accountEmail, error } of mailboxTokens) {
    if (!token) {
      const msg = error ?? `${accountEmail}: sign-in expired. Reconnect in Settings.`;
      mailboxErrors.push(msg);
      await log({ accountEmail, ok: false, error: msg });
      continue;
    }
    const touches: ContactTouchInput[] = [];
    const sightings: CandidateSighting[] = [];
    let skipped = 0;

    try {
      const filed = await ingestWeeklyProvocationsFromGmail({
        accessToken: token,
        accountEmail,
        daysBack,
      });
      provocationInserted += filed.inserted;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      provocationWarnings.push(`Weekly Provocation: ${msg}`);
      console.error("[outreach-sync.gmail] weekly provocation", err);
    }

    try {
      // Preload open drafts so a draft reply inside a sent thread never
      // becomes an Engaged Today touch, even when labels look wrong.
      const openDraftIds = new Set<string>();
      try {
        for (const id of await listGmailDraftMessageIds(token)) {
          openDraftIds.add(id);
          unsentGmailIds.add(id);
        }
      } catch (err) {
        console.error("[outreach-sync.gmail] draft list failed", err);
      }

      const sent = await searchGmailThreadPages({
        query: `${GMAIL_SENT_MAIL_QUERY} after:${afterDate}`,
        pageSize: 100,
        maxPages: GMAIL_SENT_SEARCH_PAGES,
        accessToken: token,
      });
      const wraps = await searchGmailThreadPages({
        query: `from:${OUTLOOK_WRAP_EMAIL} ${GMAIL_EXCLUDE_DRAFTS_QUERY} after:${afterDate}`,
        pageSize: 100,
        maxPages: GMAIL_SENT_SEARCH_PAGES,
        accessToken: token,
      });
      if (sent.truncated || wraps.truncated) {
        scanWarnings.push(
          `${accountEmail}: Gmail sent search stopped before the last page. Some older threads were not read.`
        );
      }
      const threads = dedupeThreadsById([...sent.threads, ...wraps.threads]);
      const fullThreads = await fetchGmailThreads(threads, token);

      for (const full of fullThreads) {
        if (!full) continue;

        for (const m of full.messages) {
          if (!m.from || !m.date) continue;
          const outbound = isFromMe(m.from);
          if (m.id && openDraftIds.has(m.id)) {
            unsentGmailIds.add(m.id);
            continue;
          }
          // Full-thread fetch includes draft replies sitting in Sent threads.
          if (
            !shouldCountGmailMessageForTouch({
              labelIds: m.labelIds,
              fromMe: outbound,
            })
          ) {
            if (
              m.id &&
              (outbound || isGmailDraftMessage({ labelIds: m.labelIds }))
            ) {
              unsentGmailIds.add(m.id);
            }
            continue;
          }
          if (new Date(m.date).getTime() < Date.now() - daysBack * 86_400_000) {
            continue;
          }

          const touchedAt = new Date(m.date).toISOString();
          const counterparties = outbound
            ? splitRecipientHeaders(m.to, m.cc)
            : [m.from];
          if (!counterparties.length) continue;

          let firstMatched = true;
          for (const raw of counterparties) {
            const email = extractEmail(raw);
            if (!email || isMyOwnAddress(email)) continue;
            const contact = lookup.resolve(raw);
            const direction = outbound ? "outbound" : "inbound";
            if (!contact) {
              skipped += 1;
              sightings.push({
                email,
                name:
                  raw.replace(/<[^>]+>/, "").replace(/["']/g, "").trim() || null,
                dateIso: touchedAt,
                subject: m.subject ?? null,
                direction,
              });
              continue;
            }
            recordEnrich(enrich, contact, email);
            const id =
              provider === GOOGLE_GMAIL
                ? firstMatched
                  ? `gmail:${m.id}`
                  : `gmail:${m.id}::${contact.id}`
                : firstMatched
                  ? m.id
                  : `${m.id}::${contact.id}`;
            firstMatched = false;
            touches.push({
              contact_id: contact.id,
              channel: "email",
              direction,
              touched_at: touchedAt,
              source: "gmail",
              // Advisors ids stay bare so existing rows still dedupe. Gmail gets a prefix.
              external_id: id,
              brief:
                oneLine(m.plaintextBody) ||
                m.snippet ||
                (outbound ? "Email sent" : "Email received"),
              subject: m.subject ?? null,
              thread_url: gmailThreadUrl(full.id),
            });
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      mailboxErrors.push(`${accountEmail}: ${msg}`);
      await log({ accountEmail, ok: false, error: msg });
      continue;
    }

    const insertResult = await insertContactTouches(touches);
    const staged = await upsertCandidateSightings(sightings, lookup);
    combined.inserted += insertResult.inserted;
    combined.duplicates += insertResult.duplicates;
    combined.cadenceUpdates += insertResult.cadenceUpdates;
    combined.errors.push(...insertResult.errors);
    matchedTotal += touches.length;
    skippedTotal += skipped;
    stagedTotal += staged.created;
    mailboxReports.push({
      accountEmail,
      matched: touches.length,
      inserted: insertResult.inserted,
      duplicates: insertResult.duplicates,
      cadenceUpdates: insertResult.cadenceUpdates,
      skipped,
      candidatesStaged: staged.created,
      unmatchedNames: staged.newNames,
      errors: insertResult.errors,
    });
  }

  await applyEmailEnrichments(enrich);
  await purgeUnsentGmailTouches({
    extraMessageIds: [...unsentGmailIds],
    force: true,
  }).catch((err) => {
    console.error("[outreach-sync.gmail] draft purge failed", err);
  });
  revalidatePaths();

  if (!mailboxTokens.length) {
    return errorResult("gmail", "Gmail is not connected.");
  }
  if (mailboxErrors.length && !combined.inserted && !matchedTotal) {
    await log({
      ok: false,
      afterDate,
      mailboxes: mailboxReports,
      errors: mailboxErrors,
    });
    return errorResult("gmail", mailboxErrors.join(" · "));
  }
  const result = okResult(
    "gmail",
    combined,
    matchedTotal,
    skippedTotal,
    stagedTotal,
    [...mailboxErrors, ...provocationWarnings, ...scanWarnings]
  );
  if (provocationInserted) result.weeklyProvocations = provocationInserted;
  await log({
    ok: result.ok,
    afterDate,
    matched: matchedTotal,
    inserted: combined.inserted,
    duplicates: combined.duplicates,
    cadenceUpdates: combined.cadenceUpdates,
    skipped: skippedTotal,
    candidatesStaged: stagedTotal,
    weeklyProvocations: provocationInserted,
    mailboxes: mailboxReports,
    errors: mailboxErrors,
    warnings: [...provocationWarnings, ...scanWarnings],
  });
  return result;
}

// ---------------------------------------------------------------------------
// Calendar sync — captures meetings from the last `daysBack` days (and
// upcoming `daysForward` days). Guests who are not in People are staged onto
// Suggested. Meetings that match at least one contact become contact_touches
// (past) and jasonos.meetings rows (Meetings tab). Reads Advisors Google
// primary and, when connected, personal Gmail primary.
// ---------------------------------------------------------------------------

export async function syncOutreachFromCalendar(opts?: {
  daysBack?: number;
  /** How far ahead to load upcoming meetings onto contact Meetings tabs. */
  daysForward?: number;
  runId?: string;
}): Promise<SyncResult> {
  const daysBack = Math.max(1, Math.min(90, opts?.daysBack ?? 30));
  const daysForward = Math.max(0, Math.min(90, opts?.daysForward ?? 30));
  const log = (payload: Record<string, unknown>) =>
    recordSyncState("gcal", payload, opts?.runId);

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return errorResult("gcal", "Supabase service role is not configured.");
  }

  const mailboxTokens = await listGoogleAccountAccess();
  if (!mailboxTokens.length) {
    await log({ error: "Google Calendar is not connected." });
    return errorResult("gcal", "Google Calendar is not connected.");
  }

  const lookup = await buildContactLookup();
  const now = Date.now();
  const timeMin = new Date(now - daysBack * 86_400_000).toISOString();
  const timeMax = new Date(now + daysForward * 86_400_000).toISOString();
  const enrich: EnrichMap = new Map();
  const combined = emptyInsertResult();
  let matchedTotal = 0;
  let skippedTotal = 0;
  let stagedTotal = 0;
  const mailboxErrors: string[] = [];
  let migrationError: string | null = null;

  for (const { token, accountEmail, error } of mailboxTokens) {
    if (!token) {
      const msg = error ?? `${accountEmail}: sign-in expired. Reconnect in Settings.`;
      mailboxErrors.push(msg);
      await log({ accountEmail, ok: false, error: msg });
      continue;
    }
    const fetched = await fetchAccountCalendarEvents({
      token,
      timeMin,
      timeMax,
    });
    if (fetched.error && !fetched.events.length) {
      mailboxErrors.push(`${accountEmail}: ${fetched.error}`);
      await log({ accountEmail, ok: false, error: fetched.error });
      continue;
    }
    if (fetched.error) {
      console.warn("[outreach-sync.gcal]", accountEmail, fetched.error);
    }

    const touches: ContactTouchInput[] = [];
    const meetingRows: CalendarMeetingUpsert[] = [];
    const sightings: CandidateSighting[] = [];
    let skipped = 0;

    for (const ev of fetched.events) {
      if (!ev.id || ev.status === "cancelled") continue;
      const eventId = ev.id;
      // Timed events preferred; all-day events use noon local so they still link.
      const startISO = ev.start?.dateTime
        ? new Date(ev.start.dateTime).toISOString()
        : ev.start?.date
          ? new Date(`${ev.start.date}T12:00:00`).toISOString()
          : null;
      if (!startISO) continue;

      const isPastOrStarted = new Date(startISO).getTime() <= now;
      const guests = calendarEventGuests(ev);
      const { matches, unmatchedGuests } = matchCalendarEventToContacts({
        title: ev.summary,
        guests,
        lookup,
      });
      if (!matches.length && !unmatchedGuests.length) continue;

      for (const guest of unmatchedGuests) {
        if (!guest.email || !guest.email.includes("@")) continue;
        sightings.push({
          email: guest.email,
          name: guest.name ?? null,
          dateIso: startISO,
          subject: ev.summary?.trim() || "Meeting",
          direction: "inbound",
        });
      }
      if (!matches.length) {
        skipped += 1;
        continue;
      }

      for (const match of matches) {
        if (match.email) {
          const alreadyOnContact = match.contact.emails.some(
            (e) => canonicalEmail(e) === canonicalEmail(match.email!)
          );
          if (alreadyOnContact) {
            // Address already on the People row — nothing to stage.
          } else {
            // Name-matched a contact but this address is new: offer Merge in
            // Suggested instead of silently writing the email onto the row.
            sightings.push({
              email: match.email,
              name: match.name ?? match.contact.name,
              dateIso: startISO,
              subject: ev.summary?.trim() || "Meeting",
              direction: "inbound",
            });
          }
        }
        const title = ev.summary?.trim() || "Meeting";
        meetingRows.push({
          contactId: match.contact.id,
          gcalEventId: eventId,
          scheduledAt: startISO,
          title,
          calendarUrl: ev.htmlLink ?? null,
          status: isPastOrStarted ? "held" : "scheduled",
        });

        if (isPastOrStarted) {
          touches.push({
            contact_id: match.contact.id,
            channel: "calendar",
            direction: "outbound",
            touched_at: startISO,
            source: "gcal",
            external_id: `${eventId}::${match.contact.id}`,
            brief: title,
            subject: ev.summary ?? null,
            thread_url: ev.htmlLink ?? null,
          });
        }
      }
    }

    const insertResult = await insertContactTouches(touches);
    const meetingResult = await upsertMeetingsFromCalendar(meetingRows);
    const staged = await upsertCandidateSightings(sightings, lookup);
    combined.inserted += insertResult.inserted;
    combined.duplicates += insertResult.duplicates;
    combined.cadenceUpdates += insertResult.cadenceUpdates;
    combined.errors.push(...insertResult.errors, ...meetingResult.errors);
    matchedTotal += meetingRows.length;
    skippedTotal += skipped;
    stagedTotal += staged.created;

    if (
      meetingResult.errors.length &&
      !insertResult.inserted &&
      !meetingResult.inserted
    ) {
      const msg = meetingResult.errors.join("; ");
      if (/gcal_event_id|column/i.test(msg)) {
        migrationError = msg;
      }
    }

    await log({
      accountEmail,
      matched: meetingRows.length,
      inserted: insertResult.inserted,
      duplicates: insertResult.duplicates,
      cadenceUpdates: insertResult.cadenceUpdates,
      meetingsInserted: meetingResult.inserted,
      meetingsUpdated: meetingResult.updated,
      skipped,
      candidatesStaged: staged.created,
      unmatchedNames: staged.newNames,
      pagesFetched: true,
      eventCount: fetched.events.length,
      calendarIds: fetched.calendarIds,
      errors: [...insertResult.errors, ...meetingResult.errors],
      ...(fetched.error ? { fetchWarning: fetched.error } : {}),
    });
  }

  await applyEmailEnrichments(enrich);
  revalidatePaths();

  if (migrationError) {
    return errorResult(
      "gcal",
      `Meetings tab sync needs migration 0052_meetings_gcal_link.sql applied (${migrationError})`
    );
  }
  if (mailboxErrors.length && !matchedTotal && !combined.inserted) {
    return errorResult("gcal", mailboxErrors.join(" · "));
  }
  return okResult(
    "gcal",
    combined,
    matchedTotal,
    skippedTotal,
    stagedTotal,
    mailboxErrors
  );
}

// ---------------------------------------------------------------------------
// Upcoming meetings — read-only lookahead used by the networking report.
// Returns future Google Calendar events whose attendees resolve to a known
// contact. Does not write touches. Returns [] when Calendar isn't connected.
// ---------------------------------------------------------------------------

export interface UpcomingCalendarMeeting {
  contactId: string;
  startISO: string;
}

export async function getUpcomingCalendarMeetings(opts?: {
  daysAhead?: number;
}): Promise<UpcomingCalendarMeeting[]> {
  const daysAhead = Math.max(1, Math.min(120, opts?.daysAhead ?? 30));
  const lookup = await buildContactLookup();
  if (!lookup.rows.length) return [];

  const now = Date.now();
  const { events } = await fetchAllPersonalCalendarEvents({
    timeMin: new Date(now).toISOString(),
    timeMax: new Date(now + daysAhead * 86_400_000).toISOString(),
  });

  const out: UpcomingCalendarMeeting[] = [];
  const seen = new Set<string>();
  for (const ev of events) {
    if (ev.status === "cancelled") continue;
    const startISO = ev.start?.dateTime ?? null;
    if (!startISO) continue;
    if (new Date(startISO).getTime() < now) continue; // future only
    const { matches } = matchCalendarEventToContacts({
      title: ev.summary,
      guests: calendarEventGuests(ev),
      lookup,
    });
    for (const match of matches) {
      const key = `${match.contact.id}::${startISO}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ contactId: match.contact.id, startISO });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Beeper sync — 1:1 chats when Desktop API is reachable.
// Soft-skips (unavailable) when Beeper isn't open / token missing / tunnel down.
// ---------------------------------------------------------------------------

export async function syncOutreachFromBeeper(opts?: {
  daysBack?: number;
  runId?: string;
  /** Wall-clock budget so Sync always finishes and writes sync_log. */
  budgetMs?: number;
}): Promise<SyncResult> {
  const daysBack = Math.max(1, Math.min(90, opts?.daysBack ?? 30));
  const log = (payload: Record<string, unknown>) =>
    recordSyncState("beeper", payload, opts?.runId);
  const { fetchDeadlineAt } = beeperSyncDeadlines({
    budgetMs: opts?.budgetMs,
    reserveMs: 10_000,
  });

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return errorResult("beeper", "Supabase service role is not configured.");
  }
  if (!await isBeeperConfigured()) {
    return unavailableBeeperResult(
      "Beeper not configured. Paste a token in Settings → Beeper (or set BEEPER_ACCESS_TOKEN).",
      opts?.runId
    );
  }

  try {
    const fetched = await fetchBeeperTouchCandidates({
      daysBack,
      maxChats: 80,
      includeInbound: true,
      deadlineAt: fetchDeadlineAt,
    });
    const candidates = fetched.candidates;
    let truncated = fetched.truncated;
    const lookup = await buildContactLookup();
    if (!lookup.rows.length) {
      await log({
        ok: true,
        matched: 0,
        inserted: 0,
        candidates: candidates.length,
        skipped: candidates.length,
        daysBack,
        chatsConsidered: fetched.chatsConsidered,
        chatsScanned: fetched.chatsScanned,
        chatsFailed: fetched.chatsFailed,
        truncated,
        note: "No contacts to match.",
      });
      return {
        ...okResult("beeper", emptyInsertResult(), 0, candidates.length),
        error:
          candidates.length > 0
            ? `Beeper found ${candidates.length} messages but no contacts to match`
            : "Beeper reachable — no recent 1:1 chats found",
      };
    }

    const touches: ContactTouchInput[] = [];
    const sightings: CandidateSighting[] = [];
    const phones = new Map<string, string>();
    const attachedChats = new Set<string>();
    let skipped = 0;

    for (const c of candidates) {
      const contact = resolveBeeperPeer(lookup, {
        name: c.peer.name,
        phone: c.peer.phone,
        email: c.peer.email,
        chatTitle: c.chatTitle,
      });
      if (!contact) {
        skipped += 1;
        const identity = beeperCandidateIdentity({
          email: c.peer.email,
          phone: c.peer.phone,
          name: c.peer.name,
          chatTitle: c.chatTitle,
        });
        if (identity) {
          sightings.push({
            email: identity.email,
            name: identity.name,
            phone: identity.phone,
            dateIso: c.timestamp,
            subject: c.network ? `Beeper · ${c.network}` : "Beeper",
            direction: c.direction,
          });
        }
        continue;
      }

      attachedChats.add(c.chatId);
      appendBeeperTouch(contact, c, touches, phones);
    }

    // Recent chats often title iMessage as a phone number. Beeper Merge Chats
    // hide those 1:1s behind a LinkedIn+iMessage inbox thread. Also keep
    // searching People-card numbers that still have no Beeper history, even
    // after a manual text takes them off overdue.
    const matchedIds = new Set(touches.map((t) => t.contact_id));
    const dueUnmatched = await loadDueContactsForBeeperNameLookup(
      lookup,
      matchedIds
    );
    let namedLookups = 0;
    let namedMatched = 0;
    const namedMisses: string[] = [];
    const dueQueue = beeperSyncPastDeadline(fetchDeadlineAt)
      ? []
      : [...dueUnmatched];
    if (dueUnmatched.length && dueQueue.length === 0) truncated = true;
    await Promise.all(
      Array.from({ length: Math.min(2, dueQueue.length) }, async () => {
        while (dueQueue.length) {
          if (beeperSyncPastDeadline(fetchDeadlineAt)) {
            truncated = true;
            dueQueue.length = 0;
            return;
          }
          const contact = dueQueue.shift();
          if (!contact) return;
          namedLookups += 1;
          try {
            const found = await fetchBeeperTouchCandidatesForContact(contact, {
              daysBack,
              includeInbound: true,
            });
            if (!found) {
              namedMisses.push(contact.name);
              continue;
            }
            if (attachedChats.has(found.chatId)) {
              namedMisses.push(`${contact.name} (chat already attached)`);
              continue;
            }
            attachedChats.add(found.chatId);
            namedMatched += 1;
            if (found.phone && !isUsablePhone(contact.phone) && normalizePhone(found.phone)) {
              phones.set(contact.id, found.phone);
            }
            for (const c of found.candidates) {
              appendBeeperTouch(contact, c, touches, phones);
            }
          } catch (err) {
            namedMisses.push(contact.name);
            if (err instanceof BeeperUnavailableError) {
              dueQueue.length = 0;
              truncated = true;
              return;
            }
            console.warn("[outreach-sync.beeper.namedLookup]", contact.name, err);
          }
        }
      })
    );

    const insert = await insertContactTouches(touches);
    await applyPhoneEnrichments(
      phones,
      new Map(lookup.rows.map((row) => [row.id, row]))
    );
    const staged = await upsertCandidateSightings(sightings, lookup);
    await log({
      ok: true,
      matched: touches.length,
      inserted: insert.inserted,
      duplicates: insert.duplicates,
      cadenceUpdates: insert.cadenceUpdates,
      skipped,
      candidates: candidates.length,
      candidatesStaged: staged.created,
      unmatchedNames: staged.newNames,
      namedLookups,
      namedMatched,
      namedMisses,
      daysBack,
      chatsConsidered: fetched.chatsConsidered,
      chatsScanned: fetched.chatsScanned,
      chatsFailed: fetched.chatsFailed,
      truncated,
    });
    revalidatePaths();

    const result = okResult(
      "beeper",
      insert,
      touches.length,
      skipped,
      staged.created
    );
    if (candidates.length === 0 && fetched.chatsScanned === 0 && truncated) {
      // Already wrote sync_log above — return soft-skip without a second row.
      return {
        ok: true,
        source: "beeper",
        matched: 0,
        inserted: 0,
        duplicates: 0,
        cadenceUpdates: 0,
        skipped: 0,
        unavailable: true,
        error:
          "No Beeper data synced (Sync ran out of time before chats loaded). Keep Beeper Desktop open and Tailscale Funnel up, then hit Sync again.",
      };
    }
    if (candidates.length === 0) {
      return {
        ...result,
        error: truncated
          ? "Beeper reachable — Sync timed out before reading chats"
          : "Beeper reachable — no recent 1:1 chats found",
      };
    }
    if (touches.length === 0 && skipped > 0) {
      return {
        ...result,
        error: `Beeper found ${candidates.length} messages; none matched contacts (${skipped} unmatched)`,
      };
    }
    if (truncated && insert.inserted === 0) {
      return {
        ...result,
        error:
          "Beeper Sync finished early to avoid hanging. Keep the Mac Mini awake and hit Sync again for the rest.",
      };
    }
    return result;
  } catch (err) {
    if (err instanceof BeeperUnavailableError) {
      return unavailableBeeperResult(err.message || BEEPER_UNAVAILABLE_MESSAGE, opts?.runId);
    }
    if (err instanceof BeeperApiError) {
      console.error("[outreach-sync.beeper.api]", err);
      await log({
        ok: false,
        error: err.message,
        daysBack,
      }).catch(() => undefined);
      return errorResult("beeper", err.message);
    }
    console.error("[outreach-sync.beeper]", err);
    const msg = err instanceof Error ? err.message : "Beeper sync failed.";
    await log({ ok: false, error: msg }).catch(() => undefined);
    return errorResult("beeper", msg);
  }
}

function unavailableBeeperResult(
  message = BEEPER_UNAVAILABLE_MESSAGE,
  runId?: string
): SyncResult {
  // Persist soft-skip so we can see the last attempt even when Funnel is down.
  void recordSyncState(
    "beeper",
    {
      ok: true,
      unavailable: true,
      error: message,
    },
    runId
  );
  return {
    ok: true,
    source: "beeper",
    matched: 0,
    inserted: 0,
    duplicates: 0,
    cadenceUpdates: 0,
    skipped: 0,
    unavailable: true,
    // Keep the detailed message (includes the URL we tried) so Sync Log
    // can show whether Settings/env tunnel or localhost was used.
    error: message || BEEPER_UNAVAILABLE_MESSAGE,
  };
}

// ---------------------------------------------------------------------------
// Outlook.com sync — Microsoft Graph mail from Sent, Inbox, Archive, and
// other non-junk folders. Outbound credit comes only from Sent Items.
// Not connected is a soft skip. Expired sign-in is a real failure so
// Settings can show reconnect.
// ---------------------------------------------------------------------------

const OUTLOOK_NOT_CONNECTED = "Outlook not connected — skipped";

export async function syncOutreachFromOutlook(opts?: {
  daysBack?: number;
  runId?: string;
}): Promise<SyncResult> {
  const daysBack = Math.max(1, Math.min(90, opts?.daysBack ?? 7));
  const log = (payload: Record<string, unknown>) =>
    recordSyncState("outlook", payload, opts?.runId);

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return errorResult("outlook", "Supabase service role is not configured.");
  }

  const account = await getOutlookAccountAccess();
  if (!account.configured) {
    return unavailableOutlookResult(OUTLOOK_NOT_CONNECTED, opts?.runId);
  }
  if (!account.token) {
    const msg = account.error ?? `${account.accountEmail}: sign-in expired. Reconnect Outlook in Settings.`;
    await log({ ok: false, accountEmail: account.accountEmail, error: msg });
    return errorResult("outlook", msg);
  }

  const lookup = await buildContactLookup();
  const sinceIso = new Date(Date.now() - daysBack * 86_400_000).toISOString();
  let provocationInserted = 0;
  const provocationWarnings: string[] = [];
  try {
    const filed = await ingestWeeklyProvocationsFromOutlook({
      accessToken: account.token,
      accountEmail: account.accountEmail,
      sinceIso,
    });
    provocationInserted = filed.inserted;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    provocationWarnings.push(`Weekly Provocation: ${msg}`);
    console.error("[outreach-sync.outlook] weekly provocation", err);
  }

  const enrich: EnrichMap = new Map();
  const touches: ContactTouchInput[] = [];
  const sightings: CandidateSighting[] = [];
  let skipped = 0;

  let fetched;
  try {
    fetched = await listOutlookMessages(account.token, sinceIso);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await log({ ok: false, accountEmail: account.accountEmail, error: msg });
    return errorResult("outlook", msg);
  }

  for (const m of fetched.messages) {
    if (!m.from || !m.date) continue;
    const touchedAt = new Date(m.date).toISOString();
    const outbound = isFromMe(m.from);
    if (
      !shouldCountOutlookMessage({
        sentDateTime: m.sentAt,
        fromMe: outbound,
        inSentItems: m.inSentItems,
      })
    ) {
      continue;
    }
    const counterparties = outbound
      ? splitRecipientHeaders(m.to, m.cc)
      : [m.from];
    if (!counterparties.length) continue;

    let firstMatched = true;
    for (const raw of counterparties) {
      const email = extractEmail(raw);
      if (!email || isMyOwnAddress(email)) continue;
      const contact = lookup.resolve(raw);
      const direction = outbound ? "outbound" : "inbound";
      if (!contact) {
        skipped += 1;
        sightings.push({
          email,
          name: raw.replace(/<[^>]+>/, "").replace(/["']/g, "").trim() || null,
          dateIso: touchedAt,
          subject: m.subject ?? null,
          direction,
        });
        continue;
      }
      recordEnrich(enrich, contact, email);
      touches.push({
        contact_id: contact.id,
        channel: "email",
        direction,
        touched_at: touchedAt,
        source: "outlook",
        external_id: firstMatched
          ? outlookTouchExternalId(m.id)
          : outlookTouchExternalId(m.id, contact.id),
        brief:
          oneLine(m.snippet) || (outbound ? "Email sent" : "Email received"),
        subject: m.subject ?? null,
        thread_url: m.webLink,
      });
      firstMatched = false;
    }
  }

  const insertResult = await insertContactTouches(touches);
  const staged = await upsertCandidateSightings(sightings, lookup);
  await applyEmailEnrichments(enrich);
  try {
    const draftIds = await listOutlookDraftMessageIds(account.token);
    await purgeUnsentOutlookTouches(draftIds);
  } catch (err) {
    console.error("[outreach-sync.outlook] draft purge failed", err);
  }
  revalidatePaths();

  const softWarnings = [...fetched.warnings, ...provocationWarnings];
  const hardErrors = insertResult.errors;
  const issues = [...hardErrors, ...softWarnings];

  if (fetched.warnings.length && !insertResult.inserted && touches.length === 0 && fetched.messages.length === 0) {
    await log({
      ok: false,
      accountEmail: account.accountEmail,
      error: softWarnings.join(" · "),
      errors: softWarnings,
    });
    return errorResult("outlook", softWarnings.join(" · "));
  }

  if (hardErrors.length && !insertResult.inserted) {
    const message = issues.join(" · ");
    await log({
      ok: false,
      accountEmail: account.accountEmail,
      matched: touches.length,
      inserted: 0,
      duplicates: insertResult.duplicates,
      cadenceUpdates: insertResult.cadenceUpdates,
      skipped,
      candidatesStaged: staged.created,
      unmatchedNames: staged.newNames,
      messageCount: fetched.messages.length,
      error: message,
      errors: hardErrors,
      warnings: softWarnings,
    });
    return {
      ...errorResult("outlook", message),
      matched: touches.length,
      skipped,
      candidatesStaged: staged.created,
      warnings: issues,
    };
  }

  const result = okResult(
    "outlook",
    insertResult,
    touches.length,
    skipped,
    staged.created,
    softWarnings
  );
  if (provocationInserted) result.weeklyProvocations = provocationInserted;
  await log({
    ok: result.ok,
    accountEmail: account.accountEmail,
    matched: touches.length,
    inserted: insertResult.inserted,
    duplicates: insertResult.duplicates,
    cadenceUpdates: insertResult.cadenceUpdates,
    skipped,
    candidatesStaged: staged.created,
    unmatchedNames: staged.newNames,
    messageCount: fetched.messages.length,
    weeklyProvocations: provocationInserted,
    ...(issues.length
      ? {
          error: issues.join(" · "),
          warnings: softWarnings,
          errors: hardErrors,
        }
      : {}),
  });
  return result;
}

function unavailableOutlookResult(
  message = OUTLOOK_NOT_CONNECTED,
  runId?: string
): SyncResult {
  void recordSyncState(
    "outlook",
    {
      ok: true,
      unavailable: true,
      error: message,
    },
    runId
  );
  return {
    ok: true,
    source: "outlook",
    matched: 0,
    inserted: 0,
    duplicates: 0,
    cadenceUpdates: 0,
    skipped: 0,
    unavailable: true,
    error: message,
  };
}

// ---------------------------------------------------------------------------
// Orchestrator — run all configured syncs and aggregate results.
// ---------------------------------------------------------------------------

/** Probe every Settings connection and stamp Last checked. Runs with Sync. */
export async function checkSettingsConnectionsOnSync() {
  const { checkConnectionsOnSync } = await import("@/lib/settings/actions");
  return checkConnectionsOnSync();
}

export async function syncOutreachAll(opts?: {
  daysBack?: number;
  daysForward?: number;
  runId?: string;
}): Promise<SyncAllResult> {
  const ranAt = new Date().toISOString();
  const [gmail, gcal, beeper, outlook] = await Promise.allSettled([
    syncOutreachFromGmail(opts),
    syncOutreachFromCalendar(opts),
    syncOutreachFromBeeper(opts),
    syncOutreachFromOutlook(opts),
  ]);

  return {
    ok:
      (gmail.status === "fulfilled" && gmail.value.ok) ||
      (gcal.status === "fulfilled" && gcal.value.ok) ||
      (beeper.status === "fulfilled" &&
        beeper.value.ok &&
        !beeper.value.unavailable) ||
      (outlook.status === "fulfilled" &&
        outlook.value.ok &&
        !outlook.value.unavailable),
    ranAt,
    gmail: settled(gmail),
    gcal: settled(gcal),
    beeper: settled(beeper),
    outlook: settled(outlook),
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function emptyInsertResult(): InsertTouchesResult {
  return { inserted: 0, duplicates: 0, cadenceUpdates: 0, errors: [] };
}

function okResult(
  source: SyncResultSource,
  insert: InsertTouchesResult,
  matched: number,
  skipped: number,
  candidatesStaged = 0,
  warnings: string[] = []
): SyncResult {
  return {
    ok: true,
    source,
    matched,
    inserted: insert.inserted,
    duplicates: insert.duplicates,
    cadenceUpdates: insert.cadenceUpdates,
    skipped,
    candidatesStaged,
    error:
      warnings[0] ??
      (insert.errors.length ? insert.errors.join("; ") : undefined),
    warnings: warnings.length ? warnings : undefined,
  };
}

function errorResult(source: SyncResultSource, error: string): SyncResult {
  return {
    ok: false,
    source,
    matched: 0,
    inserted: 0,
    duplicates: 0,
    cadenceUpdates: 0,
    skipped: 0,
    error,
  };
}

function settled<T extends SyncResult>(
  r: PromiseSettledResult<T>
): SyncResult | null {
  if (r.status === "fulfilled") return r.value;
  return null;
}

function oneLine(value: string | null | undefined): string {
  if (!value) return "";
  return value.replace(/\s+/g, " ").trim().slice(0, 200);
}

function dedupeThreadsById<T extends { id: string }>(threads: T[]): T[] {
  return [...new Map(threads.map((t) => [t.id, t])).values()];
}

/** Open threads a few at a time so a full sent-mail scan stays inside the sync budget. */
async function fetchGmailThreads(
  threads: Array<{ id: string }>,
  token: string
): Promise<Array<Awaited<ReturnType<typeof getGmailThread>>>> {
  const out: Array<Awaited<ReturnType<typeof getGmailThread>>> = new Array(
    threads.length
  );
  let next = 0;
  const workers = Array.from({ length: Math.min(4, threads.length) }, async () => {
    while (next < threads.length) {
      const index = next;
      next += 1;
      const thread = threads[index];
      out[index] = thread ? await getGmailThread(thread.id, token) : null;
    }
  });
  await Promise.all(workers);
  return out;
}

function revalidatePaths() {
  revalidatePath("/outreach");
  revalidatePath("/outreach/queue");
  revalidatePath("/outreach/schedule");
  revalidatePath("/outreach/people");
  revalidatePath("/outreach/suggested");
  revalidatePath("/settings/sync-log");
}

/** Connected mailboxes the Sync UI can show as live progress steps. */
export async function listSyncTargets(): Promise<{
  gmailAccounts: Array<{ email: string; label: string }>;
  outlook: { email: string; connected: boolean } | null;
}> {
  const [mailboxes, outlook] = await Promise.all([
    listGoogleAccountAccess(),
    getOutlookConnectionStatus(),
  ]);
  return {
    gmailAccounts: mailboxes.map((m) => ({
      email: m.accountEmail,
      label:
        m.provider === GOOGLE_GMAIL
          ? "Personal Gmail"
          : "Advisors Gmail",
    })),
    outlook: outlook.oauthConfigured
      ? {
          email: outlook.email ?? "Outlook",
          connected: outlook.connected,
        }
      : null,
  };
}
