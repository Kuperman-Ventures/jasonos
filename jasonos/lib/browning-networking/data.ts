import "server-only";

import { createServiceRoleClient } from "@/lib/supabase/server";
import { etYmd } from "@/lib/dates";
import {
  fetchAccountCalendarEvents,
  type CalendarApiEvent,
} from "@/lib/integrations/google-calendar";
import { listGoogleAccessTokens } from "@/lib/integrations/google-tokens";
import {
  pickFollowUpForContact,
  type SentFollowupMatchRow,
} from "./email-followup";
import type { BusyBlock } from "./types";
import { addCalendarDays, firstEligibleYmd, lastEligibleYmd, wallToUtc } from "./slots";
import { matchOfferedSlot } from "./chosen-time";
import { futureSlots, slotStillOpen } from "./reply-schedule";
import type {
  BrowningNetworkingPage,
  HandoffBrief,
  HandoffRecord,
  HandoffSlot,
  HandoffStatus,
} from "./types";

export type { BusyBlock, BrowningNetworkingPage, HandoffRecord };

function hasConfig(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

function asSlots(value: unknown): HandoffSlot[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || typeof row.start !== "string" || typeof row.end !== "string") {
      return [];
    }
    return [{ id: row.id, start: row.start, end: row.end }];
  });
}

function asBrief(value: unknown): HandoffBrief | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.who !== "string" || typeof row.why !== "string") return null;
  const questions = Array.isArray(row.questions)
    ? row.questions.filter((q): q is string => typeof q === "string")
    : [];
  return {
    who: row.who,
    why: row.why,
    overlap: typeof row.overlap === "string" ? row.overlap : "",
    questions,
    ask: typeof row.ask === "string" ? row.ask : "",
  };
}

function chosenSlotFromRow(row: Record<string, unknown>): string | null {
  const stored = (row.chosen_slot_start as string | null) ?? null;
  if (stored && slotStillOpen(stored)) return stored;
  const reply = String(row.reply_excerpt ?? "").trim();
  if (!reply) return stored;
  return matchOfferedSlot(futureSlots(asSlots(row.slots)), reply)?.start ?? stored;
}

function mapRow(
  row: Record<string, unknown>,
  emailFollowUp: HandoffRecord["emailFollowUp"] = null
): HandoffRecord {
  return {
    id: String(row.id),
    gmailAccount: String(row.gmail_account ?? ""),
    gmailThreadId: (row.gmail_thread_id as string | null) ?? null,
    subject: (row.subject as string | null) ?? null,
    receivedAt: (row.received_at as string | null) ?? null,
    contactName: (row.contact_name as string | null) ?? null,
    contactEmail: (row.contact_email as string | null) ?? null,
    contactPhone: (row.contact_phone as string | null) ?? null,
    linkedinUrl: (row.linkedin_url as string | null) ?? null,
    contactTitle: (row.contact_title as string | null) ?? null,
    contactCompany: (row.contact_company as string | null) ?? null,
    availabilityNote: (row.availability_note as string | null) ?? null,
    whyTheyReplied: (row.why_they_replied as string | null) ?? null,
    existingContactId: (row.existing_contact_id as string | null) ?? null,
    createdContactId: (row.created_contact_id as string | null) ?? null,
    slots: asSlots(row.slots),
    draftBody: (row.draft_body as string | null) ?? null,
    gmailDraftId: (row.gmail_draft_id as string | null) ?? null,
    gmailDraftUrl: (row.gmail_draft_url as string | null) ?? null,
    callTitle: (row.call_title as string | null) ?? null,
    callStartsAt: (row.call_starts_at as string | null) ?? null,
    callEndsAt: (row.call_ends_at as string | null) ?? null,
    brief: asBrief(row.brief),
    thankYouBody: (row.thank_you_body as string | null) ?? null,
    thankYouSource: (row.thank_you_source as string | null) ?? null,
    lastOutreachSubject: (row.last_outreach_subject as string | null) ?? null,
    lastOutreachSentAt: (row.last_outreach_sent_at as string | null) ?? null,
    replyExcerpt: (row.reply_excerpt as string | null) ?? null,
    chosenSlotStart: chosenSlotFromRow(row),
    inviteSlots: asSlots(row.invite_slots),
    replyRead: (row.reply_read as string | null) ?? null,
    sourceKind: row.source_kind === "packet" ? "packet" : "intro",
    status: (row.status as HandoffStatus) ?? "times_ready",
    emailFollowUp,
  };
}

export async function getBrowningNetworkingPage(): Promise<BrowningNetworkingPage> {
  const now = new Date();
  const eligibleYmd = firstEligibleYmd(now);
  // Wide enough for Waiting associate: offered slots + near-term mystery meetings.
  const lastYmd = addCalendarDays(lastEligibleYmd(now), 21);
  const empty: BrowningNetworkingPage = {
    configured: hasConfig(),
    handoffs: [],
    busy: [],
    eligibleYmd,
    lastYmd,
  };
  if (!hasConfig()) {
    return { ...empty, error: "Supabase is not configured." };
  }

  const sb = createServiceRoleClient();
  try {
    const { persistChosenSlotsFromReplies, refreshWaitingInviteSlots } = await import("./invite-refresh");
    await persistChosenSlotsFromReplies(sb);
    await refreshWaitingInviteSlots(sb, { useAi: false });
  } catch (err) {
    console.error("[browning-networking] invite refresh", err);
  }
  const [{ data, error }, followupsResult] = await Promise.all([
    sb
      .from("browning_handoffs")
      .select("*")
      .neq("status", "dismissed")
      .order("received_at", { ascending: false })
      .limit(100),
    sb
      .from("sent_email_followups")
      .select("status, follow_up_due, follow_up_days, to_line, recipients, account_email")
      .in("status", ["new", "scheduled"])
      .order("sent_at", { ascending: false })
      .limit(200),
  ]);
  if (error) {
    return { ...empty, error: error.message };
  }

  const followupRows = (followupsResult.data ?? []) as SentFollowupMatchRow[];
  if (followupsResult.error) {
    console.error("[browning-networking] email follow-ups", followupsResult.error);
  }

  const busy = await loadBusy(etYmd(now), lastYmd);
  return {
    ...empty,
    handoffs: (data ?? []).map((row) => {
      const record = row as Record<string, unknown>;
      const emailFollowUp = pickFollowUpForContact(
        followupRows,
        (record.contact_email as string | null) ?? null
      );
      return mapRow(record, emailFollowUp);
    }),
    busy,
  };
}

export async function loadBusy(fromYmd: string, toYmd: string): Promise<BusyBlock[]> {
  const tokens = await listGoogleAccessTokens();
  if (!tokens.length) return [];
  const timeMin = wallToUtc(fromYmd, 0).toISOString();
  const timeMax = wallToUtc(toYmd, 23 * 60 + 59).toISOString();
  const lists = await Promise.all(
    tokens.map((account) =>
      fetchAccountCalendarEvents({
        token: account.token,
        timeMin,
        timeMax,
      }).catch(() => ({ events: [] as CalendarApiEvent[] }))
    )
  );
  const blocks: BusyBlock[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const event of list.events) {
      const block = eventToBusy(event);
      if (!block) continue;
      const key = `${block.title}|${block.start}|${block.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      blocks.push(block);
    }
  }
  return blocks;
}

function eventToBusy(event: CalendarApiEvent): BusyBlock | null {
  if (event.status === "cancelled") return null;
  const title = event.summary?.trim() || "Busy";
  const eventId = event.id?.trim() || null;
  if (event.start?.date && !event.start.dateTime) {
    return {
      title,
      start: event.start.date,
      end: event.end?.date || event.start.date,
      allDay: true,
      eventId,
    };
  }
  if (!event.start?.dateTime || !event.end?.dateTime) return null;
  const tagged = event.extendedProperties?.private?.browningHold === "1";
  const titledHold = title.toLowerCase().startsWith("hold ·");
  return {
    title,
    start: event.start.dateTime,
    end: event.end.dateTime,
    eventId,
    ...(tagged || titledHold
      ? {
          tentativeHold: true,
          holdHandoffId: tagged ? event.extendedProperties?.private?.handoffId || null : null,
        }
      : {}),
  };
}

export function schedulingWindowYmd(now = new Date()): { fromYmd: string; toYmd: string } {
  return {
    fromYmd: etYmd(now),
    toYmd: addCalendarDays(lastEligibleYmd(now), 7),
  };
}
