"use server";

import { revalidatePath } from "next/cache";
import { recordUserAction } from "@/lib/actions/action-log";
import { etYmd } from "@/lib/dates";
import { loadBusy } from "@/lib/browning-networking/data";
import { canEditOfferedTimes, canReofferTimes } from "@/lib/browning-networking/lanes";
import { connectMeetingTitle } from "@/lib/browning-networking/draft";
import { composeThankYouDraft } from "@/lib/browning-networking/thank-you-compose";
import { searchGranolaForContact } from "@/lib/integrations/granola";
import { syncHandoffHolds, syncOpenHandoffHolds } from "@/lib/browning-networking/hold-sync";
import { buildBrowningPlan, loadHandoffForPrep } from "@/lib/browning-networking/prep-link";
import { persistDraft, runBrowningNetworking } from "@/lib/browning-networking/run";
import { createGoogleMeetInvite } from "@/lib/integrations/google-calendar";
import { ADVISORS_ACCOUNT_EMAIL, listGoogleAccessTokens } from "@/lib/integrations/google-tokens";
import { addCalendarDays, firstEligibleYmd, lastEligibleYmd } from "@/lib/browning-networking/slots";
import { futureSlots, proposeInviteSlots } from "@/lib/browning-networking/reply-schedule";
import type { HandoffSlot, HandoffStatus } from "@/lib/browning-networking/types";
import { setCadence } from "@/lib/server-actions/outreach";
import { appendSyncLog } from "@/lib/outreach/sync-log";
import { createServiceRoleClient } from "@/lib/supabase/server";
import type { CadenceInterval } from "@/lib/outreach/types";

type ActionResult = { ok: true; holdWarning?: string } | { ok: false; error: string };

async function syncHolds(
  sb: ReturnType<typeof createServiceRoleClient>,
  handoffId: string,
  force = false
): Promise<string | undefined> {
  const result = await syncHandoffHolds(sb, handoffId, { force });
  if (!result.ok) return result.error;
  return result.warning;
}

function configured(): { ok: false; error: string } | null {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { ok: false, error: "Supabase is not configured." };
  }
  return null;
}

function revalidate() {
  revalidatePath("/outreach/browning-networking");
  revalidatePath("/");
}

export async function checkBrowningHandoffs(runId?: string): Promise<
  | {
      ok: true;
      created: number;
      found: number;
      followUps: number;
      olderFound: number;
      preps: number;
      sentReplies: number;
    }
  | { ok: false; error: string }
> {
  const result = await runBrowningNetworking();
  await appendSyncLog(
    "browning",
    {
      ok: result.ok,
      created: result.created,
      followUps: result.followUps,
      preps: result.preps,
      found: result.found,
      sentReplies: result.sentReplies,
      error: result.error,
    },
    runId
  );
  revalidate();
  if (!result.ok) return { ok: false, error: result.error || "Check failed." };
  return {
    ok: true,
    created: result.created,
    found: result.found,
    followUps: result.followUps,
    olderFound: result.olderFound,
    preps: result.preps,
    sentReplies: result.sentReplies,
  };
}

export async function saveHandoffSlots(
  handoffId: string,
  slots: HandoffSlot[]
): Promise<ActionResult> {
  const guard = configured();
  if (guard) return guard;
  const cleaned = sanitizeSlots(slots);
  if (!cleaned.ok) return cleaned;
  const sb = createServiceRoleClient();
  const { data: existing, error: existingError } = await sb
    .from("browning_handoffs")
    .select("status, call_starts_at, source_kind, reply_excerpt, chosen_slot_start")
    .eq("id", handoffId)
    .maybeSingle();
  if (existingError || !existing) {
    return { ok: false, error: existingError?.message || "Handoff not found." };
  }
  const laneRow = {
    status: existing.status as HandoffStatus,
    callStartsAt: (existing.call_starts_at as string | null) ?? null,
    sourceKind: (existing.source_kind as string | null) ?? "intro",
    replyExcerpt: (existing.reply_excerpt as string | null) ?? null,
    chosenSlotStart: (existing.chosen_slot_start as string | null) ?? null,
  };
  if (!canEditOfferedTimes(laneRow) && !canReofferTimes(laneRow)) {
    return { ok: false, error: "This meeting is already set." };
  }
  const { error } = await sb
    .from("browning_handoffs")
    .update({
      slots: cleaned.slots,
      ...(canReofferTimes(laneRow) ? { invite_slots: cleaned.slots } : {}),
    })
    .eq("id", handoffId);
  if (error) return { ok: false, error: error.message };
  const holdWarning = await syncHolds(sb, handoffId);
  revalidate();
  return holdWarning ? { ok: true, holdWarning } : { ok: true };
}

export async function openHandoffReply(
  handoffId: string,
  slots: HandoffSlot[]
): Promise<{ ok: true; url: string; savedInGmail: boolean } | { ok: false; error: string }> {
  const guard = configured();
  if (guard) return guard;
  const cleaned = sanitizeSlots(slots);
  if (!cleaned.ok) return cleaned;
  const result = await persistDraft({ handoffId, slots: cleaned.slots });
  revalidate();
  return result;
}

export async function markHandoffActedOn(handoffId: string): Promise<ActionResult> {
  const guard = configured();
  if (guard) return guard;
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("browning_handoffs")
    .select("status, call_starts_at, card_id, contact_name")
    .eq("id", handoffId)
    .maybeSingle();
  if (error || !data) return { ok: false, error: error?.message || "Handoff not found." };
  const alreadyBooked =
    Boolean(data.call_starts_at) ||
    data.status === "booked" ||
    data.status === "brief_ready" ||
    data.status === "thank_you_ready";
  if (alreadyBooked) {
    return { ok: false, error: "This meeting is already on your calendar." };
  }
  const { error: updateError } = await sb
    .from("browning_handoffs")
    .update({ status: "acted_on" })
    .eq("id", handoffId);
  if (updateError) return { ok: false, error: updateError.message };
  if (data.card_id) {
    await sb.from("cards").update({ state: "actioned" }).eq("id", data.card_id as string);
  }
  const holdWarning = await syncHolds(sb, handoffId);
  const actedName =
    typeof data.contact_name === "string" && data.contact_name.trim()
      ? data.contact_name.trim()
      : "Handoff";
  await recordUserAction({
    verb: "Acted on",
    area: "Browning",
    subject: actedName,
    targetTable: "browning_handoffs",
    targetId: handoffId,
  });
  revalidate();
  return holdWarning ? { ok: true, holdWarning } : { ok: true };
}

/** Remove a false-positive handoff. Stays dismissed so Check will not add them again. */
export async function dismissHandoff(handoffId: string): Promise<ActionResult> {
  const guard = configured();
  if (guard) return guard;
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("browning_handoffs")
    .select("status, call_starts_at, card_id, contact_name")
    .eq("id", handoffId)
    .maybeSingle();
  if (error || !data) return { ok: false, error: error?.message || "Handoff not found." };
  if (data.status === "dismissed") return { ok: true };
  const meetingSet =
    Boolean(data.call_starts_at) ||
    data.status === "booked" ||
    data.status === "brief_ready" ||
    data.status === "thank_you_ready";
  if (meetingSet) {
    return { ok: false, error: "This meeting is already on your calendar. Clear it there first." };
  }
  const { error: updateError } = await sb
    .from("browning_handoffs")
    .update({ status: "dismissed" })
    .eq("id", handoffId);
  if (updateError) return { ok: false, error: updateError.message };
  if (data.card_id) {
    await sb.from("cards").update({ state: "dismissed" }).eq("id", data.card_id as string);
  }
  const holdWarning = await syncHolds(sb, handoffId, true);
  const dismissedName =
    typeof data.contact_name === "string" && data.contact_name.trim()
      ? data.contact_name.trim()
      : "Handoff";
  await recordUserAction({
    verb: "Dismissed",
    area: "Browning",
    subject: dismissedName,
    targetTable: "browning_handoffs",
    targetId: handoffId,
  });
  revalidate();
  return holdWarning ? { ok: true, holdWarning } : { ok: true };
}

export async function saveHandoffContactEmail(
  handoffId: string,
  email: string
): Promise<ActionResult> {
  const guard = configured();
  if (guard) return guard;
  const cleaned = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
    return { ok: false, error: "That does not look like an email address." };
  }
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("browning_handoffs")
    .select("id, created_contact_id, existing_contact_id")
    .eq("id", handoffId)
    .maybeSingle();
  if (error || !data) return { ok: false, error: error?.message || "Handoff not found." };
  const { error: updateError } = await sb
    .from("browning_handoffs")
    .update({ contact_email: cleaned })
    .eq("id", handoffId);
  if (updateError) return { ok: false, error: updateError.message };
  const contactId =
    (data.created_contact_id as string | null) ||
    (data.existing_contact_id as string | null);
  if (contactId) {
    const { data: contact } = await sb
      .from("contacts")
      .select("emails")
      .eq("id", contactId)
      .maybeSingle();
    const emails = Array.isArray(contact?.emails)
      ? (contact.emails as string[]).filter(Boolean)
      : [];
    if (!emails.some((item) => item.toLowerCase() === cleaned)) {
      await sb
        .from("contacts")
        .update({ emails: [...emails, cleaned] })
        .eq("id", contactId);
    }
  }
  revalidate();
  return { ok: true };
}

/** Link an existing calendar event to a waiting handoff — moves them to Meeting set. */
export async function associateHandoffMeeting(
  handoffId: string,
  meeting: {
    eventId: string;
    title: string;
    start: string;
    end: string;
  }
): Promise<ActionResult> {
  const guard = configured();
  if (guard) return guard;
  const eventId = meeting.eventId?.trim();
  if (!eventId) return { ok: false, error: "Pick a calendar meeting." };
  const startsAt = Date.parse(meeting.start);
  const endsAt = Date.parse(meeting.end);
  if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt) {
    return { ok: false, error: "That calendar block has no usable time." };
  }

  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("browning_handoffs")
    .select("id, status, call_starts_at, brief")
    .eq("id", handoffId)
    .maybeSingle();
  if (error || !data) return { ok: false, error: error?.message || "Handoff not found." };
  if (
    data.call_starts_at ||
    data.status === "booked" ||
    data.status === "brief_ready" ||
    data.status === "thank_you_ready"
  ) {
    return { ok: false, error: "This person is already on Meeting set." };
  }
  if (data.status !== "acted_on" && data.status !== "follow_up" && data.status !== "times_ready" && data.status !== "draft_ready") {
    return { ok: false, error: "Only waiting handoffs can be linked to a meeting." };
  }

  const title = meeting.title?.trim() || "Networking call";
  const { error: updateError } = await sb
    .from("browning_handoffs")
    .update({
      call_event_id: eventId,
      call_title: title,
      call_starts_at: new Date(startsAt).toISOString(),
      call_ends_at: new Date(endsAt).toISOString(),
      status: data.brief ? "brief_ready" : "booked",
    })
    .eq("id", handoffId);
  if (updateError) return { ok: false, error: updateError.message };
  const holdWarning = await syncHolds(sb, handoffId, true);
  revalidate();
  return holdWarning ? { ok: true, holdWarning } : { ok: true };
}

export async function setHandoffCadence(
  handoffId: string,
  cadence: CadenceInterval
): Promise<ActionResult> {
  const guard = configured();
  if (guard) return guard;
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("browning_handoffs")
    .select("created_contact_id, existing_contact_id")
    .eq("id", handoffId)
    .maybeSingle();
  if (error || !data) return { ok: false, error: error?.message || "Handoff not found." };
  if (data.existing_contact_id) {
    return {
      ok: false,
      error: "This person is already in your contacts. This page will not change that record.",
    };
  }
  if (!data.created_contact_id) {
    return { ok: false, error: "No contact was created for this handoff." };
  }
  const result = await setCadence(data.created_contact_id as string, cadence);
  revalidate();
  return result;
}

export async function draftThankYouFromNotes(
  handoffId: string,
  notes: string
): Promise<ActionResult> {
  const guard = configured();
  if (guard) return guard;
  const summary = notes.trim();
  if (summary.length < 20) {
    return { ok: false, error: "Paste a few lines from the call first." };
  }
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("browning_handoffs")
    .select("contact_name")
    .eq("id", handoffId)
    .maybeSingle();
  if (error || !data) return { ok: false, error: error?.message || "Handoff not found." };
  const composed = await composeThankYouDraft({
    name: (data.contact_name as string | null) ?? null,
    summary,
  });
  const { error: updateError } = await sb
    .from("browning_handoffs")
    .update({
      thank_you_body: composed.body,
      thank_you_source: "notes",
      status: "thank_you_ready",
    })
    .eq("id", handoffId);
  if (updateError) return { ok: false, error: updateError.message };
  revalidate();
  return { ok: true };
}

export async function pullGranolaThankYou(
  handoffId: string
): Promise<ActionResult> {
  const guard = configured();
  if (guard) return guard;
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("browning_handoffs")
    .select("contact_name, contact_email, call_starts_at, call_event_id")
    .eq("id", handoffId)
    .maybeSingle();
  if (error || !data) return { ok: false, error: error?.message || "Handoff not found." };
  const name = ((data.contact_name as string | null) ?? "").trim();
  if (!name) return { ok: false, error: "This handoff has no name to match in Granola." };
  const note = await searchGranolaForContact({
    contactName: name,
    email: (data.contact_email as string | null) ?? null,
    aroundIso: (data.call_starts_at as string | null) ?? null,
    calendarEventId: (data.call_event_id as string | null) ?? null,
  });
  if (!note.found || !note.summary) {
    return { ok: false, error: note.error || "No Granola note for this call yet." };
  }
  const composed = await composeThankYouDraft({ name, summary: note.summary });
  const { error: updateError } = await sb
    .from("browning_handoffs")
    .update({
      thank_you_body: composed.body,
      thank_you_source: "granola",
      status: "thank_you_ready",
    })
    .eq("id", handoffId);
  if (updateError) return { ok: false, error: updateError.message };
  revalidate();
  return { ok: true };
}

export async function sendMeetInvite(
  handoffId: string,
  slotStart: string
): Promise<{ ok: true; meetUrl: string | null } | { ok: false; error: string }> {
  const guard = configured();
  if (guard) return guard;
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("browning_handoffs")
    .select("contact_name, contact_email, slots, invite_slots, reply_excerpt, chosen_slot_start, call_starts_at, brief")
    .eq("id", handoffId)
    .maybeSingle();
  if (error || !data) return { ok: false, error: error?.message || "Handoff not found." };
  if (data.call_starts_at) return { ok: false, error: "This meeting is already on the calendar." };
  const email = (data.contact_email as string | null) ?? "";
  if (!email) return { ok: false, error: "No email address for this person." };
  const slots = Array.isArray(data.slots) ? (data.slots as HandoffSlot[]) : [];
  const inviteSlots = Array.isArray(data.invite_slots) ? (data.invite_slots as HandoffSlot[]) : [];
  let slot =
    [...futureSlots(inviteSlots), ...futureSlots(slots)].find(
      (item) => item?.start && Date.parse(item.start) === Date.parse(slotStart)
    ) ?? null;
  if (!slot?.start && data.reply_excerpt) {
    const now = new Date();
    const busy = await loadBusy(etYmd(now), addCalendarDays(lastEligibleYmd(now), 35));
    const proposed = proposeInviteSlots({
      reply: String(data.reply_excerpt),
      now,
      busy,
      offeredSlots: slots,
      chosenSlotStart: (data.chosen_slot_start as string | null) ?? null,
    });
    slot = proposed.slots.find((item) => Date.parse(item.start) === Date.parse(slotStart)) ?? null;
  }
  if (!slot?.start || !slot.end) return { ok: false, error: "Pick one of the times listed for this invite." };
  if (Date.parse(slot.start) < Date.now() - 5 * 60 * 1000) {
    return { ok: false, error: "That time has already passed." };
  }
  const tokens = await listGoogleAccessTokens();
  const token = tokens.find((account) => account.accountEmail === ADVISORS_ACCOUNT_EMAIL)?.token;
  if (!token) return { ok: false, error: "Advisors Google is not connected." };
  const name = ((data.contact_name as string | null) ?? "").trim();
  const title = connectMeetingTitle(name);
  const created = await createGoogleMeetInvite({
    token,
    summary: title,
    startIso: new Date(slot.start).toISOString(),
    endIso: new Date(slot.end).toISOString(),
    attendeeEmail: email,
  });
  if (!created.ok) return { ok: false, error: created.error };
  const { error: updateError } = await sb
    .from("browning_handoffs")
    .update({
      call_event_id: created.eventId,
      call_title: title,
      call_starts_at: new Date(slot.start).toISOString(),
      call_ends_at: new Date(slot.end).toISOString(),
      status: data.brief ? "brief_ready" : "booked",
    })
    .eq("id", handoffId);
  if (updateError) return { ok: false, error: updateError.message };
  await syncHolds(sb, handoffId, true);
  revalidate();
  return { ok: true, meetUrl: created.meetUrl };
}

export async function syncBrowningTentativeHolds(): Promise<
  { ok: true; changed: number; warning?: string } | { ok: false; error: string }
> {
  const guard = configured();
  if (guard) return guard;
  const result = await syncOpenHandoffHolds(createServiceRoleClient());
  if (result.ok && result.changed > 0) revalidate();
  return result;
}

/** Rebuild the Browning first/second-call plan onto a prep. Replaces points. */
export async function rebuildBrowningPlan(input: {
  prepId: string;
  force?: boolean;
}): Promise<{ ok: true; built: boolean; strategyName?: string } | { ok: false; error: string }> {
  const guard = configured();
  if (guard) return guard;
  const prepId = input.prepId.trim();
  if (!prepId) return { ok: false, error: "Meeting prep not found." };
  const sb = createServiceRoleClient();
  const { data: prep, error } = await sb
    .from("meeting_preps")
    .select("id, handoff_id")
    .eq("id", prepId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!prep) return { ok: false, error: "Meeting prep not found." };
  let handoffId = (prep.handoff_id as string | null) ?? null;
  if (!handoffId) {
    const { data: byPrep } = await sb
      .from("browning_handoffs")
      .select("id")
      .eq("prep_id", prepId)
      .maybeSingle();
    handoffId = (byPrep?.id as string | null) ?? null;
  }
  if (!handoffId) return { ok: false, error: "No Browning handoff linked to this meeting." };
  const handoff = await loadHandoffForPrep(sb, handoffId);
  if (!handoff) return { ok: false, error: "Browning handoff not found." };
  const result = await buildBrowningPlan(prepId, handoff, { force: Boolean(input.force) });
  if (result.ok) {
    revalidatePath(`/meetings/${prepId}`);
    revalidatePath("/live");
  }
  return result;
}

export async function loadCalendarBusy(fromYmd: string, toYmd: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromYmd) || !/^\d{4}-\d{2}-\d{2}$/.test(toYmd)) {
    return [];
  }
  return loadBusy(fromYmd, toYmd);
}

function sanitizeSlots(
  slots: HandoffSlot[]
): { ok: true; slots: HandoffSlot[] } | { ok: false; error: string } {
  if (!Array.isArray(slots) || slots.length > 8) {
    return { ok: false, error: "Keep it to eight times or fewer." };
  }
  const earliest = firstEligibleYmd(new Date());
  const latest = addCalendarDays(earliest, 45);
  const cleaned: HandoffSlot[] = [];
  for (const slot of slots) {
    if (!slot?.id || !slot.start || !slot.end) {
      return { ok: false, error: "A time is missing a start." };
    }
    const start = Date.parse(slot.start);
    const end = Date.parse(slot.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      return { ok: false, error: "A time is not a real range." };
    }
    const day = etYmd(slot.start);
    if (day < earliest) {
      return { ok: false, error: "That time is inside the 3 business day window." };
    }
    if (day > latest) {
      return { ok: false, error: "That time is too far out." };
    }
    cleaned.push({
      id: slot.id,
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
    });
  }
  return { ok: true, slots: cleaned };
}
