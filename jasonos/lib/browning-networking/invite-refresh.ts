import "server-only";

import { etYmd } from "@/lib/dates";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { loadBusy } from "./data";
import {
  futureSlots,
  proposeInviteSlots,
  readReplySchedule,
  slotStillOpen,
} from "./reply-schedule";
import { refineReplySchedule } from "./reply-schedule-ai";
import { addCalendarDays, isHoliday, lastEligibleYmd } from "./slots";
import { matchOfferedSlot } from "./chosen-time";
import type { HandoffSlot } from "./types";

type Sb = ReturnType<typeof createServiceRoleClient>;

export async function persistChosenSlotsFromReplies(sb: Sb): Promise<number> {
  const { data, error } = await sb
    .from("browning_handoffs")
    .select("id, reply_excerpt, slots, chosen_slot_start, reply_read, invite_slots, status, call_starts_at")
    .is("call_starts_at", null)
    .in("status", ["times_ready", "draft_ready", "acted_on", "follow_up"])
    .not("reply_excerpt", "is", null)
    .limit(40);
  if (error) {
    console.error("[browning-networking] chosen slot load", error);
    return 0;
  }

  const now = new Date();
  let changed = 0;
  for (const row of data ?? []) {
    const reply = String(row.reply_excerpt ?? "").trim();
    if (!reply) continue;
    const existing = (row.chosen_slot_start as string | null) ?? null;
    if (existing && slotStillOpen(existing, now)) continue;
    const offered = futureSlots(asSlots(row.slots), now);
    const hit = matchOfferedSlot(offered, reply);
    if (!hit) continue;
    const { error: saveError } = await sb
      .from("browning_handoffs")
      .update({
        chosen_slot_start: hit.start,
        invite_slots: offered,
        reply_read: "They picked one of the times you offered.",
      })
      .eq("id", String(row.id));
    if (saveError) {
      console.error("[browning-networking] chosen slot save", saveError);
      continue;
    }
    changed += 1;
  }
  return changed;
}

export async function refreshWaitingInviteSlots(
  sb: Sb,
  opts: { useAi?: boolean } = {}
): Promise<number> {
  const { data, error } = await sb
    .from("browning_handoffs")
    .select(
      "id, reply_excerpt, slots, invite_slots, reply_read, chosen_slot_start, status, call_starts_at"
    )
    .is("call_starts_at", null)
    .in("status", ["acted_on", "follow_up"])
    .not("reply_excerpt", "is", null)
    .limit(40);
  if (error) {
    if (/invite_slots|reply_read/.test(error.message)) return 0;
    console.error("[browning-networking] invite refresh load", error);
    return 0;
  }

  const now = new Date();
  const toYmd = addCalendarDays(lastEligibleYmd(now), 35);
  const busy = await loadBusy(etYmd(now), toYmd);
  let changed = 0;
  for (const row of data ?? []) {
    const updated = await refreshInviteSlotsForRow(sb, row as Record<string, unknown>, {
      now,
      busy,
      useAi: Boolean(opts.useAi),
    });
    if (updated) changed += 1;
  }
  return changed;
}

export async function refreshInviteSlotsForRow(
  sb: Sb,
  row: Record<string, unknown>,
  opts: {
    now?: Date;
    busy?: { start: string; end: string; allDay?: boolean }[];
    useAi?: boolean;
  } = {}
): Promise<boolean> {
  const reply = String(row.reply_excerpt ?? "").trim();
  if (!reply) return false;
  const now = opts.now ?? new Date();
  const offered = asSlots(row.slots);
  const storedInvite = asSlots(row.invite_slots);
  const chosen = (row.chosen_slot_start as string | null) ?? null;
  const heuristic = readReplySchedule({
    reply,
    now,
    offeredSlots: offered,
    chosenSlotStart: chosen,
  });

  const storedStillOpen =
    storedInvite.length > 0 &&
    storedInvite.every(
      (slot) => slotStillOpen(slot.start, now) && !isHoliday(etYmd(slot.start))
    );
  const storedHonorsWindow =
    storedStillOpen &&
    (!heuristic.notBeforeYmd ||
      storedInvite.every((slot) => etYmd(slot.start) >= heuristic.notBeforeYmd!));
  const alreadyRead = Boolean(String(row.reply_read ?? "").trim());
  const heuristicPinned = Boolean(
    heuristic.pickedOfferedSlot || heuristic.notBeforeYmd || heuristic.availabilityNote
  );
  if (storedHonorsWindow && alreadyRead) return false;
  if (storedHonorsWindow && !opts.useAi) return false;
  if (storedHonorsWindow && opts.useAi && heuristicPinned) return false;

  const read = opts.useAi
    ? await refineReplySchedule({ reply, now, heuristic })
    : heuristic;
  const proposed = proposeInviteSlots({
    reply,
    now,
    busy: opts.busy,
    offeredSlots: offered,
    chosenSlotStart: chosen,
    read,
  });
  const nextSlots = futureSlots(proposed.slots, now);
  const nextRead =
    opts.useAi || heuristicPinned || proposed.read.pickedOfferedSlot
      ? proposed.read.summary
      : ((row.reply_read as string | null) ?? null);
  if (
    sameSlots(storedInvite, nextSlots) &&
    String(row.reply_read ?? "") === nextRead
  ) {
    return false;
  }

  const { error } = await sb
    .from("browning_handoffs")
    .update({
      invite_slots: nextSlots,
      reply_read: nextRead,
    })
    .eq("id", String(row.id));
  if (error) {
    if (!/invite_slots|reply_read/.test(error.message)) {
      console.error("[browning-networking] invite refresh save", error);
    }
    return false;
  }
  return true;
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

function sameSlots(a: HandoffSlot[], b: HandoffSlot[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((slot, i) => slot.start === b[i]?.start && slot.end === b[i]?.end);
}
