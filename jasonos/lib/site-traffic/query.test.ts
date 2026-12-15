import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyticsUrl, readAggregateRows, readVisitTotals } from "./query.ts";
import { VERCEL_ANALYTICS_TEAM_ID } from "./sites.ts";

describe("Vercel analytics query", () => {
  it("builds the count URL with team, project, and OData filter", () => {
    const url = analyticsUrl(
      "count",
      {
        projectId: "prj_book",
        since: "2026-12-01",
        until: "2026-12-07",
        filter: "startswith(route,'/book')",
      },
      VERCEL_ANALYTICS_TEAM_ID
    );
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://api.vercel.com");
    assert.equal(parsed.pathname, "/v1/query/web-analytics/visits/count");
    assert.equal(parsed.searchParams.get("teamId"), "team_uFyCOeOfVhFupRzUagQzCYiI");
    assert.equal(parsed.searchParams.get("projectId"), "prj_book");
    assert.equal(parsed.searchParams.get("filter"), "startswith(route,'/book')");
    assert.equal(parsed.searchParams.get("since"), "2026-12-01");
    assert.equal(url.includes("Bearer"), false);
  });

  it("repeats by for the aggregate breakdown", () => {
    const url = analyticsUrl(
      "aggregate",
      {
        projectId: "prj_ka",
        since: "2026-12-09",
        until: "2026-12-15",
        by: ["day", "referrerHostname"],
        limit: 25,
        filter: "not startswith(route,'/book')",
      },
      VERCEL_ANALYTICS_TEAM_ID
    );
    const parsed = new URL(url);
    assert.equal(parsed.pathname, "/v1/query/web-analytics/visits/aggregate");
    assert.deepEqual(parsed.searchParams.getAll("by"), ["day", "referrerHostname"]);
    assert.equal(parsed.searchParams.get("limit"), "25");
    assert.equal(parsed.searchParams.get("filter"), "not startswith(route,'/book')");
  });

  it("reads count and aggregate payloads", () => {
    assert.deepEqual(readVisitTotals({ data: { pageviews: 12, visitors: 5 } }), {
      pageviews: 12,
      visitors: 5,
    });
    const rows = readAggregateRows({
      data: [{ timestamp: "2026-12-15T00:00:00.000Z", pageviews: 3, visitors: 2 }],
    });
    assert.equal(rows[0]?.visitors, 2);
  });
});
