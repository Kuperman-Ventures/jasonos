import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { etYmd } from "@/lib/dates";
import {
  futureSlots,
  inviteSlotsForHandoff,
  proposeInviteSlots,
  readReplySchedule,
} from "./reply-schedule";
import type { HandoffSlot } from "./types";

const NOW = new Date("2026-12-22T17:00:00.000Z");
const STALE: HandoffSlot[] = [
  { id: "a", start: "2026-12-17T16:00:00.000Z", end: "2026-12-17T16:30:00.000Z" },
  { id: "b", start: "2026-12-18T16:00:00.000Z", end: "2026-12-18T16:30:00.000Z" },
];
const OPEN: HandoffSlot[] = [
  { id: "open", start: "2026-12-28T16:00:00.000Z", end: "2026-12-28T16:30:00.000Z" },
];

describe("reply schedule", () => {
  it("never offers original times whose dates have already passed", () => {
    assert.deepEqual(futureSlots(STALE, NOW), []);
    const proposed = proposeInviteSlots({
      reply: "Sorry for the delay. Happy to talk.",
      now: NOW,
      busy: [],
      offeredSlots: STALE,
    });
    assert.equal(proposed.read.originalsExpired, true);
    assert.match(proposed.read.summary, /already passed/i);
    assert.ok(proposed.slots.length >= 2);
    for (const slot of proposed.slots) {
      assert.ok(Date.parse(slot.start) > NOW.getTime());
      assert.ok(etYmd(slot.start) >= "2026-12-22");
    }
    const shown = inviteSlotsForHandoff({
      reply: "Sorry for the delay. Happy to talk.",
      now: NOW,
      offeredSlots: STALE,
    });
    assert.equal(
      shown.slots.some((slot) => STALE.some((old) => old.start === slot.start)),
      false
    );
  });

  it("reads James asking for the new year and drops stale December times", () => {
    const reply =
      "hey jason- apologies for not getting back to this sooner. would love to chat - could we set something up for the new year? jb";
    const read = readReplySchedule({ reply, now: NOW, offeredSlots: STALE });
    assert.match(read.summary, /new year/i);
    assert.equal(read.notBeforeYmd, "2027-01-05");
    assert.equal(read.pickedOfferedSlot, false);

    const proposed = proposeInviteSlots({
      reply,
      now: NOW,
      busy: [],
      offeredSlots: STALE,
    });
    assert.ok(proposed.slots.length >= 2);
    for (const slot of proposed.slots) {
      assert.ok(etYmd(slot.start) >= "2027-01-05");
    }
  });

  it("reads Rob asking for 6pm or later", () => {
    const reply =
      "my schedule is up in the air from 9 to 5. are you ok doing something like 6pm or later?";
    const read = readReplySchedule({ reply, now: NOW, offeredSlots: STALE });
    assert.match(read.summary, /later time of day/i);
    const proposed = proposeInviteSlots({
      reply,
      now: NOW,
      busy: [],
      offeredSlots: STALE,
    });
    assert.ok(proposed.slots.length >= 1);
    for (const slot of proposed.slots) {
      const hour = Number(
        new Date(slot.start).toLocaleString("en-US", {
          timeZone: "America/New_York",
          hour: "2-digit",
          hourCycle: "h23",
        })
      );
      assert.ok(hour >= 18, `expected evening slot, got ${hour}`);
      assert.ok(Date.parse(slot.start) > NOW.getTime());
    }
  });

  it("keeps a still-open offered slot they picked", () => {
    const read = readReplySchedule({
      reply: "Monday works.",
      now: NOW,
      offeredSlots: OPEN,
      chosenSlotStart: OPEN[0]!.start,
    });
    assert.equal(read.pickedOfferedSlot, true);
    const proposed = proposeInviteSlots({
      reply: "Monday works.",
      now: NOW,
      offeredSlots: OPEN,
      chosenSlotStart: OPEN[0]!.start,
    });
    assert.deepEqual(
      proposed.slots.map((slot) => slot.start),
      [OPEN[0]!.start]
    );
  });

  it("treats a named date in the reply as a pick even before chosen_slot_start is saved", () => {
    const offered: HandoffSlot[] = [
      { id: "jan7", start: "2027-01-07T15:00:00.000Z", end: "2027-01-07T15:30:00.000Z" },
      { id: "jan11", start: "2027-01-11T20:00:00.000Z", end: "2027-01-11T20:30:00.000Z" },
      { id: "jan13", start: "2027-01-13T16:00:00.000Z", end: "2027-01-13T16:30:00.000Z" },
    ];
    const reply =
      "let's shoot for the time on the 7th! jb on dec 22, 2026, at 13:02, jason kuperman wrote: james, happy to talk in the new year.";
    const read = readReplySchedule({ reply, now: NOW, offeredSlots: offered });
    assert.equal(read.pickedOfferedSlot, true);
    const proposed = proposeInviteSlots({ reply, now: NOW, offeredSlots: offered });
    assert.deepEqual(
      proposed.slots.map((slot) => slot.start),
      offered.map((slot) => slot.start)
    );
  });

  it("keeps still-open original times when the reply does not change the window", () => {
    const proposed = proposeInviteSlots({
      reply: "Sounds good, happy to talk.",
      now: NOW,
      offeredSlots: OPEN,
    });
    assert.deepEqual(
      proposed.slots.map((slot) => slot.start),
      [OPEN[0]!.start]
    );
  });
});
