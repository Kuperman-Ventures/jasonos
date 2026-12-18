import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { touchCapsuleLabel } from "./touch-capsule.ts";

describe("touchCapsuleLabel", () => {
  it("labels today, yesterday, and the rest of this Monday week", () => {
    const wednesday = "2026-12-16";
    assert.equal(touchCapsuleLabel("2026-12-16", wednesday), "Today");
    assert.equal(touchCapsuleLabel("2026-12-15", wednesday), "Yesterday");
    assert.equal(touchCapsuleLabel("2026-12-14", wednesday), "This Week");
  });

  it("gives no capsule outside this week or when there is no touch", () => {
    const wednesday = "2026-12-16";
    assert.equal(touchCapsuleLabel("2026-12-13", wednesday), null);
    assert.equal(touchCapsuleLabel("2026-12-17", wednesday), null);
    assert.equal(touchCapsuleLabel(null, wednesday), null);
  });

  it("keeps Yesterday on Monday, even though Sunday is last week", () => {
    assert.equal(touchCapsuleLabel("2026-12-13", "2026-12-14"), "Yesterday");
    assert.equal(touchCapsuleLabel("2026-12-14", "2026-12-14"), "Today");
    assert.equal(touchCapsuleLabel("2026-12-12", "2026-12-14"), null);
  });

  it("labels Monday as Yesterday on Tuesday, not This Week", () => {
    assert.equal(touchCapsuleLabel("2026-12-14", "2026-12-15"), "Yesterday");
    assert.equal(touchCapsuleLabel("2026-12-13", "2026-12-15"), null);
  });

  it("still labels a touch when the stored value includes a time", () => {
    const wednesday = "2026-12-16";
    assert.equal(touchCapsuleLabel("2026-12-16T00:00:00", wednesday), "Today");
    assert.equal(touchCapsuleLabel("2026-12-15T23:10:00.000Z", wednesday), "Yesterday");
    assert.equal(touchCapsuleLabel("2026-12-14T12:00:00Z", wednesday), "This Week");
  });
});
