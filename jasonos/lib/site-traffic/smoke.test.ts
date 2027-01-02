import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { smokeHeadline, smokeRowsFromRuns } from "./smoke-rows.ts";

describe("smoke-test traffic labels", () => {
  it("counts each run on its Eastern day and leaves the visitor rows alone", () => {
    const rows = smokeRowsFromRuns(
      [
        { createdAt: "2027-01-01T13:00:29.709Z", failed: 0 },
        { createdAt: "2026-12-31T13:00:27.349Z", failed: 1 },
        { createdAt: "2026-12-20T13:00:00.000Z", failed: 0 },
      ],
      "2027-01-01"
    );
    const today = rows.filter((row) => row.day === "2027-01-01");
    assert.equal(today.find((row) => row.key === "runs")?.value, 1);
    assert.equal(today.find((row) => row.key === "passed")?.value, 1);
    assert.equal(today.find((row) => row.key === "failed")?.value, 0);
    const prior = rows.filter((row) => row.day === "2026-12-31");
    assert.equal(prior.find((row) => row.key === "failed")?.value, 1);
    assert.equal(rows.some((row) => row.day === "2026-12-20"), false);
    assert.equal(rows.every((row) => row.metric === "smoke_test" && row.site === "toolbox"), true);

    const headline = smokeHeadline(rows, "2026-12-26", "2027-01-01");
    assert.equal(headline.synced, true);
    assert.equal(headline.runs, 2);
    assert.equal(headline.passed, 1);
    assert.equal(headline.failed, 1);
  });

  it("stores a zero day when no smoke test ran", () => {
    const rows = smokeRowsFromRuns([], "2027-01-01");
    assert.equal(rows.length, 21);
    assert.equal(smokeHeadline(rows, "2026-12-26", "2027-01-01").runs, 0);
    assert.equal(smokeHeadline([], "2026-12-26", "2027-01-01").synced, false);
  });
});
