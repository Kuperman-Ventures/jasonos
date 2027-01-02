import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchOfferedSlot } from "./chosen-time";
import type { HandoffSlot } from "./types";

const slots: HandoffSlot[] = [
  { id: "thu", start: "2026-10-01T21:00:00.000Z", end: "2026-10-01T21:30:00.000Z" },
  { id: "fri", start: "2026-10-02T21:00:00.000Z", end: "2026-10-02T21:30:00.000Z" },
  { id: "mon", start: "2026-10-05T14:00:00.000Z", end: "2026-10-05T14:30:00.000Z" },
];

describe("chosen time", () => {
  it("picks the one weekday they named", () => {
    const hit = matchOfferedSlot(slots, "Thursday works for me.");
    assert.equal(hit?.id, "thu");
  });

  it("does not pick when they name two days", () => {
    assert.equal(matchOfferedSlot(slots, "Thursday or Friday after 5."), null);
  });

  it("ignores the quoted list of every time", () => {
    const hit = matchOfferedSlot(
      slots,
      `Thursday works.\nOn Mon, Sep 28, 2026 at 2:00 PM Jason wrote:\nThu. Oct 1 @ 5:00pm ET\nFri. Oct 2 @ 5:00pm ET\nMon. Oct 5 @ 10:00am ET`
    );
    assert.equal(hit?.id, "thu");
  });

  it("picks a single clock time", () => {
    const hit = matchOfferedSlot(slots, "10:00am is good.");
    assert.equal(hit?.id, "mon");
  });

  it("uses first, second, or last when they say so", () => {
    assert.equal(matchOfferedSlot(slots, "The second one.")?.id, "fri");
    assert.equal(matchOfferedSlot(slots, "Let's do the last time.")?.id, "mon");
  });

  it("picks the 7th when James names that date and the quoted offer lists every time", () => {
    const january: HandoffSlot[] = [
      { id: "jan7", start: "2027-01-07T15:00:00.000Z", end: "2027-01-07T15:30:00.000Z" },
      { id: "jan11", start: "2027-01-11T20:00:00.000Z", end: "2027-01-11T20:30:00.000Z" },
      { id: "jan13", start: "2027-01-13T16:00:00.000Z", end: "2027-01-13T16:30:00.000Z" },
    ];
    const hit = matchOfferedSlot(
      january,
      "let&#39;s shoot for the time on the 7th! jb on dec 22, 2026, at 13:02, jason kuperman &lt;jason@kupermanadvisors.com&gt; wrote: james, happy to talk in the new year. some options from my side would be: Thu. Jan 7 @ 10:00am ET Mon. Jan 11 @ 3:00pm ET Wed. Jan 13 @ 11:00am ET"
    );
    assert.equal(hit?.id, "jan7");
  });
});
