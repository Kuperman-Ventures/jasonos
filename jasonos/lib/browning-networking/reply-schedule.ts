// Read a Browning reply for scheduling constraints. Deterministic first;
// a later AI pass can fill gaps, but "new year", "6pm or later", and
// expired original offers should never depend on a model.

import { etYmd } from "@/lib/dates";
import { matchOfferedSlot, replyWords } from "./chosen-time";
import { addCalendarDays, isWeekday, proposeSlots, type BusyInterval } from "./slots";
import type { HandoffSlot } from "./types";

const OPEN_GRACE_MS = 5 * 60_000;

export type ReplyScheduleRead = {
  /** Short line for Jason: what the reply asked for. */
  summary: string;
  /** Combined note fed to slot proposal (time-of-day windows). */
  availabilityNote: string | null;
  notBeforeYmd: string | null;
  pickedOfferedSlot: boolean;
  originalsExpired: boolean;
};

export function slotStillOpen(start: string, now = new Date()): boolean {
  const ms = Date.parse(start);
  return Number.isFinite(ms) && ms > now.getTime() - OPEN_GRACE_MS;
}

export function futureSlots(slots: HandoffSlot[], now = new Date()): HandoffSlot[] {
  return [...slots]
    .filter((slot) => slotStillOpen(slot.start, now))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

export function readReplySchedule(input: {
  reply: string;
  now?: Date;
  offeredSlots?: HandoffSlot[];
  chosenSlotStart?: string | null;
}): ReplyScheduleRead {
  const now = input.now ?? new Date();
  const text = replyWords(input.reply);
  const offered = input.offeredSlots ?? [];
  const stillOpen = futureSlots(offered, now);
  const originalsExpired = offered.length > 0 && stillOpen.length === 0;
  const matched = matchOfferedSlot(stillOpen, input.reply);
  const chosen = input.chosenSlotStart
    ? offered.find((slot) => Date.parse(slot.start) === Date.parse(input.chosenSlotStart!))
    : matched;
  const chosenStillOpen = Boolean(chosen && slotStillOpen(chosen.start, now));
  if (chosenStillOpen) {
    return {
      summary: "They picked one of the times you offered.",
      availabilityNote: null,
      notBeforeYmd: null,
      pickedOfferedSlot: true,
      originalsExpired: false,
    };
  }

  const notes: string[] = [];
  let notBeforeYmd: string | null = null;
  let availabilityNote: string | null = null;

  if (/\b(new year|after new year'?s?)\b/.test(text)) {
    notBeforeYmd = firstWeekdayOnOrAfter(newYearStartYmd(now));
    notes.push("They asked to set something up for the new year.");
  } else if (/\bafter the holidays?\b/.test(text)) {
    const year = etYmd(now).slice(0, 4);
    const afterHolidays = `${year}-12-27`;
    notBeforeYmd = firstWeekdayOnOrAfter(
      etYmd(now) < afterHolidays ? afterHolidays : addCalendarDays(etYmd(now), 1)
    );
    notes.push("They asked for after the holidays.");
  } else if (/\bnext week\b/.test(text)) {
    notBeforeYmd = nextMondayYmd(now);
    notes.push("They asked for next week.");
  }

  if (
    /(\d{1,2})\s*(?:p\.?m\.?)?\s*or later/.test(text) ||
    /after\s*\d{1,2}/.test(text) ||
    /\bevening/.test(text) ||
    /after work|after hours/.test(text)
  ) {
    availabilityNote = text;
    notes.push("They asked for a later time of day.");
  }

  if (originalsExpired || (offered.length > 0 && stillOpen.length < offered.length)) {
    notes.push("The times you first offered have already passed.");
  }

  if (!notes.length) {
    notes.push(
      stillOpen.length
        ? "They wrote back without picking one of the times. Confirm before you send an invite."
        : "They wrote back. Pick a new time before you send an invite."
    );
  }

  return {
    summary: notes.join(" "),
    availabilityNote,
    notBeforeYmd,
    pickedOfferedSlot: false,
    originalsExpired,
  };
}

export function proposeInviteSlots(input: {
  reply: string;
  now?: Date;
  busy?: BusyInterval[];
  offeredSlots?: HandoffSlot[];
  chosenSlotStart?: string | null;
  read?: ReplyScheduleRead;
}): { read: ReplyScheduleRead; slots: HandoffSlot[] } {
  const now = input.now ?? new Date();
  const read =
    input.read ??
    readReplySchedule({
      reply: input.reply,
      now,
      offeredSlots: input.offeredSlots,
      chosenSlotStart: input.chosenSlotStart,
    });
  if (read.pickedOfferedSlot) {
    return { read, slots: futureSlots(input.offeredSlots ?? [], now) };
  }

  const stillOpen = futureSlots(input.offeredSlots ?? [], now);
  const constrained = Boolean(read.notBeforeYmd || read.availabilityNote);
  if (!constrained && stillOpen.length) {
    return { read, slots: stillOpen };
  }

  const slots = futureSlots(
    proposeSlots({
      now,
      busy: input.busy,
      availabilityNote: read.availabilityNote,
      notBeforeYmd: read.notBeforeYmd,
    }),
    now
  );
  return { read, slots };
}

export function inviteSlotsForHandoff(input: {
  reply: string | null;
  now?: Date;
  offeredSlots?: HandoffSlot[];
  inviteSlots?: HandoffSlot[];
  chosenSlotStart?: string | null;
  busy?: BusyInterval[];
}): { read: ReplyScheduleRead | null; slots: HandoffSlot[] } {
  const now = input.now ?? new Date();
  const reply = input.reply?.trim() ?? "";
  if (!reply) {
    return { read: null, slots: futureSlots(input.offeredSlots ?? [], now) };
  }
  const persisted = futureSlots(input.inviteSlots ?? [], now);
  const read = readReplySchedule({
    reply,
    now,
    offeredSlots: input.offeredSlots,
    chosenSlotStart: input.chosenSlotStart,
  });
  if (read.pickedOfferedSlot) {
    return { read, slots: futureSlots(input.offeredSlots ?? [], now) };
  }
  if (persisted.length) {
    return { read, slots: persisted };
  }
  return proposeInviteSlots({
    reply,
    now,
    busy: input.busy,
    offeredSlots: input.offeredSlots,
    chosenSlotStart: input.chosenSlotStart,
    read,
  });
}

export function mergeReplyReads(
  heuristic: ReplyScheduleRead,
  ai: Partial<ReplyScheduleRead> | null
): ReplyScheduleRead {
  if (!ai || heuristic.pickedOfferedSlot) return heuristic;
  const notBeforeYmd = heuristic.notBeforeYmd ?? validYmd(ai.notBeforeYmd);
  const availabilityNote = heuristic.availabilityNote ?? (ai.availabilityNote?.trim() || null);
  const summary = ai.summary?.trim() || heuristic.summary;
  return {
    ...heuristic,
    summary:
      heuristic.originalsExpired && !/already passed/i.test(summary)
        ? `${summary} The times you first offered have already passed.`
        : summary,
    availabilityNote,
    notBeforeYmd,
  };
}

function validYmd(value: string | null | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return value;
}

function newYearStartYmd(now: Date): string {
  const ymd = etYmd(now);
  const year = Number(ymd.slice(0, 4));
  const thisYear = `${year}-01-05`;
  return ymd < thisYear ? thisYear : `${year + 1}-01-05`;
}

function nextMondayYmd(now: Date): string {
  let cursor = addCalendarDays(etYmd(now), 1);
  while (weekdayUtc(cursor) !== 1) cursor = addCalendarDays(cursor, 1);
  return cursor;
}

function firstWeekdayOnOrAfter(ymd: string): string {
  let cursor = ymd;
  while (!isWeekday(cursor)) cursor = addCalendarDays(cursor, 1);
  return cursor;
}

function weekdayUtc(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
}
