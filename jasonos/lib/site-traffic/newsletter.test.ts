import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { issueFromPost, keepRecordedTotals, newsletterDays } from "./newsletter.ts";

describe("lossless newsletter rows", () => {
  it("counts signups by the day they were created and leaves unsubscribes empty", () => {
    const created = Math.floor(Date.parse("2026-12-15T15:00:00.000Z") / 1000);
    const rows = newsletterDays(
      [
        { status: "active", created },
        { status: "invalid", created },
        { status: "inactive", created: Math.floor(Date.parse("2026-12-02T15:00:00.000Z") / 1000) },
      ],
      40,
      "2026-12-15"
    );
    const latest = rows.find((row) => row.day === "2026-12-15");
    const earlier = rows.find((row) => row.day === "2026-12-02");
    assert.equal(latest?.subscribersNew, 1);
    assert.equal(latest?.subscribersTotal, 40);
    assert.equal(latest?.subscribersUnsubscribed, null);
    assert.equal(earlier?.subscribersNew, 1);
    assert.equal(earlier?.subscribersTotal, null);
    assert.equal(rows.length, 14);
  });

  it("turns a sent post into an issue and skips drafts", () => {
    const sent = Math.floor(Date.parse("2026-12-10T15:00:00.000Z") / 1000);
    const issue = issueFromPost({
      id: "post_1",
      title: "Compression",
      status: "confirmed",
      publish_date: sent,
      stats: { email: { recipients: 10, opens: 4, unique_opens: 3, clicks: 2, unique_clicks: 1 }, web: { views: 8 } },
    });
    assert.equal(issue?.utmCampaign, "2026-12-10");
    assert.equal(issue?.recipients, 10);
    assert.equal(issue?.webViews, 8);
    assert.equal(
      issueFromPost({ id: "post_2", title: "Draft", status: "draft", publish_date: sent }),
      null
    );
  });

  it("keeps a list size already stored for earlier days", () => {
    const kept = keepRecordedTotals(
      [
        { day: "2026-12-14", subscribersTotal: null, subscribersNew: 1, subscribersUnsubscribed: null },
        { day: "2026-12-15", subscribersTotal: 40, subscribersNew: 2, subscribersUnsubscribed: null },
      ],
      [{ day: "2026-12-14", subscribersTotal: 12 }]
    );
    assert.equal(kept.find((row) => row.day === "2026-12-14")?.subscribersTotal, 12);
    assert.equal(kept.find((row) => row.day === "2026-12-15")?.subscribersTotal, 40);
  });
});
