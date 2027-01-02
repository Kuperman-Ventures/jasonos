import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TOTAL_KEY } from "./rows.ts";
import {
  analyticsEnableLinks,
  analyticsErrorText,
  breakdownRows,
  measurementIdOf,
  pageKey,
  referrerKey,
  totalRows,
} from "./ga-rows.ts";

const headers = {
  dimensionHeaders: [{ name: "date" }],
  metricHeaders: [{ name: "totalUsers" }, { name: "screenPageViews" }],
};

describe("Google Analytics rows", () => {
  it("stores users and page views, and fills a quiet day with zero", () => {
    const rows = totalRows(
      "book",
      {
        ...headers,
        rows: [
          {
            dimensionValues: [{ value: "20261216" }],
            metricValues: [{ value: "3" }, { value: "5" }],
          },
        ],
      },
      ["2026-12-15", "2026-12-16"]
    );
    const views = rows.find(
      (row) => row.day === "2026-12-16" && row.metric === "pageviews" && row.key === TOTAL_KEY
    );
    const quiet = rows.find(
      (row) => row.day === "2026-12-15" && row.metric === "pageviews" && row.key === TOTAL_KEY
    );
    assert.equal(views?.value, 5);
    assert.equal(quiet?.value, 0);
    assert.equal(rows.find((row) => row.day === "2026-12-16" && row.metric === "visitors")?.value, 3);
  });

  it("keeps the homepage path and treats a blank referrer as direct", () => {
    assert.equal(pageKey("/worksheets/"), "/worksheets");
    assert.equal(pageKey("/"), "/");
    assert.equal(referrerKey(""), "(direct)");
    assert.equal(referrerKey("https://www.google.com/search"), "google.com");
    const rows = breakdownRows(
      "book",
      {
        dimensionHeaders: [{ name: "date" }, { name: "pagePath" }],
        metricHeaders: [{ name: "totalUsers" }, { name: "screenPageViews" }],
        rows: [
          {
            dimensionValues: [{ value: "20261216" }, { value: "/" }],
            metricValues: [{ value: "2" }, { value: "4" }],
          },
        ],
      },
      ["2026-12-16"],
      "pagePath",
      "route",
      "root"
    );
    assert.equal(rows.find((row) => row.metric === "pageviews")?.key, "/");
    assert.equal(rows.find((row) => row.metric === "pageviews")?.value, 4);
  });

  it("says the Analytics API is off instead of a truncated refusal", () => {
    const text = analyticsErrorText(
      403,
      JSON.stringify({
        error: {
          message:
            "Google Analytics Admin API has not been used in project 781597608119 before or it is disabled.",
        },
      })
    );
    assert.match(text, /Admin API is turned off/);
    assert.equal(text.includes("refused"), false);
    const links = analyticsEnableLinks(
      "Enable it by visiting https://console.developers.google.com/apis/api/analyticsadmin.googleapis.com/overview?project=781597608119"
    );
    assert.equal(links.length, 2);
    assert.match(links[1]?.href ?? "", /analyticsdata/);
  });

  it("reads the measurement id from a web stream", () => {
    assert.equal(
      measurementIdOf({ webStreamData: { measurementId: "G-F466T1P0GG" } }),
      "G-F466T1P0GG"
    );
  });
});
