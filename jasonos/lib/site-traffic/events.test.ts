import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eventRows } from "./events.ts";

describe("custom event rows", () => {
  it("keeps the label and drops blanks", () => {
    const rows = eventRows(
      "ka",
      "cta_click",
      "label",
      {
        data: [
          { timestamp: "2026-12-15T00:00:00.000Z", eventData: "refactor_sprint_hero", count: 2 },
          { timestamp: "2026-12-15T00:00:00.000Z", eventData: "", count: 4 },
          { timestamp: "2026-12-01T00:00:00.000Z", eventData: "old", count: 9 },
        ],
      },
      ["2026-12-15"]
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.key, "refactor_sprint_hero");
    assert.equal(rows[0]?.value, 2);
    assert.equal(rows[0]?.dimension, "label");
  });
});
