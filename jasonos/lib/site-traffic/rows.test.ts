import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TRAFFIC_SITES } from "./sites.ts";
import {
  DIRECT_KEY,
  PAIR_SEP,
  TOTAL_KEY,
  buildSyncRows,
  utcDayWindow,
  type AnalyticsSource,
} from "./rows.ts";

describe("site traffic sync rows", () => {
  it("asks each site for daily totals and breakdowns", async () => {
    const calls: Array<{
      projectId: string;
      filter?: string;
      by?: string[];
      since?: string;
      until?: string;
    }> = [];
    const source: AnalyticsSource = {
      async aggregateVisits(query) {
        calls.push({
          projectId: query.projectId,
          filter: query.filter,
          by: query.by,
          since: query.since,
          until: query.until,
        });
        if (query.by?.length === 1 && query.by[0] === "day") {
          return [
            { timestamp: `${query.since}T00:00:00.000Z`, pageviews: 10, visitors: 4 },
            { timestamp: `${query.until}T00:00:00.000Z`, pageviews: 8, visitors: 3 },
          ];
        }
        if (query.by?.includes("referrerHostname")) {
          return [{ referrerHostname: "", pageviews: 2, visitors: 1 }];
        }
        if (query.by?.includes("utmSource") && query.by.includes("utmMedium")) {
          return [{ utmSource: "newsletter", utmMedium: "email", pageviews: 2, visitors: 1 }];
        }
        if (query.by?.includes("utmSource") && query.by.includes("utmCampaign")) {
          return [{ utmSource: "newsletter", utmCampaign: "launch", pageviews: 2, visitors: 1 }];
        }
        if (query.by?.includes("utmSource")) {
          return [{ utmSource: "newsletter", pageviews: 5, visitors: 2 }];
        }
        if (query.by?.includes("route")) {
          return [{ route: "/book", pageviews: 6, visitors: 2 }];
        }
        return [];
      },
    };

    const built = await buildSyncRows(source, "2026-12-15");
    assert.equal(built.sites.every((site) => site.ok), true);
    assert.equal(built.sites.map((site) => site.site).join(","), "ka,book,refactor,toolbox,college");

    const filters = new Map<string, Set<string>>();
    for (const call of calls) {
      const bucket = filters.get(call.projectId) ?? new Set<string>();
      bucket.add(call.filter ?? "");
      filters.set(call.projectId, bucket);
    }
    const advisors = TRAFFIC_SITES[0];
    const book = TRAFFIC_SITES[1];
    const sprint = TRAFFIC_SITES[2];
    assert.ok(filters.get(advisors.projectId)?.has(advisors.filter ?? ""));
    assert.ok(filters.get(book.projectId)?.has(book.filter ?? ""));
    assert.ok(filters.get(sprint.projectId)?.has(""));
    assert.equal(advisors.projectId, book.projectId);
    assert.notEqual(sprint.projectId, advisors.projectId);

    const window = utcDayWindow("2026-12-09");
    const breakdown = calls.find((call) => call.by?.includes("referrerHostname"));
    assert.equal(breakdown?.since, window.since);
    assert.equal(breakdown?.until, window.until);
    const totals = calls.find((call) => call.by?.length === 1 && call.by[0] === "day");
    assert.equal(totals?.since, "2026-12-09");
    assert.equal(totals?.until, "2026-12-15");

    const kaVisitors = built.rows.filter(
      (row) => row.site === "ka" && row.metric === "visitors" && row.dimension === "total"
    );
    assert.ok(kaVisitors.some((row) => row.key === TOTAL_KEY && row.day === "2026-12-09"));
    assert.ok(
      built.rows.some(
        (row) => row.site === "book" && row.dimension === "referrer" && row.key === DIRECT_KEY
      )
    );
    assert.ok(
      built.rows.some(
        (row) =>
          row.site === "refactor" &&
          row.dimension === "utm_medium" &&
          row.key === `newsletter${PAIR_SEP}email`
      )
    );
  });
});
