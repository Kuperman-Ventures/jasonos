import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TRAFFIC_EMPTY_MESSAGE } from "./copy.ts";
import { buildTrafficView } from "./aggregate.ts";
import { PAIR_SEP, TOTAL_KEY, type TrafficRow } from "./rows.ts";

function row(partial: TrafficRow): TrafficRow {
  return partial;
}

describe("traffic dashboard aggregates", () => {
  it("uses the empty-state sentence when there are no rows", () => {
    const view = buildTrafficView([], { today: "2026-12-15", empty: true });
    assert.equal(view.empty, true);
    assert.equal(
      TRAFFIC_EMPTY_MESSAGE,
      "No traffic data yet. Run Sync now in Settings → Connections."
    );
    assert.equal(view.sites.length, 5);
    assert.equal(view.sites.find((site) => site.site === "toolbox")?.collecting, true);
    assert.equal(view.sites.find((site) => site.site === "college")?.collecting, true);
  });

  it("compares the last 7 days with the prior 7 and ranks the last 30", () => {
    const rows: TrafficRow[] = [];
    for (let day = 1; day <= 14; day += 1) {
      const ymd = `2026-12-${String(day).padStart(2, "0")}`;
      const visitors = day <= 7 ? 10 : 20;
      rows.push(
        row({ day: ymd, site: "ka", metric: "visitors", dimension: "total", key: TOTAL_KEY, value: visitors }),
        row({ day: ymd, site: "ka", metric: "pageviews", dimension: "total", key: TOTAL_KEY, value: visitors * 2 })
      );
    }
    rows.push(
      row({
        day: "2026-12-14",
        site: "ka",
        metric: "visitors",
        dimension: "referrer",
        key: "google.com",
        value: 9,
      }),
      row({
        day: "2026-12-14",
        site: "ka",
        metric: "visitors",
        dimension: "referrer",
        key: "Others",
        value: 50,
      }),
      row({
        day: "2026-12-14",
        site: "ka",
        metric: "visitors",
        dimension: "utm_source",
        key: "newsletter",
        value: 7,
      }),
      row({
        day: "2026-12-14",
        site: "ka",
        metric: "visitors",
        dimension: "utm_medium",
        key: `newsletter${PAIR_SEP}email`,
        value: 7,
      }),
      row({
        day: "2026-12-14",
        site: "ka",
        metric: "visitors",
        dimension: "utm_campaign",
        key: `newsletter${PAIR_SEP}launch`,
        value: 4,
      }),
      row({
        day: "2026-12-14",
        site: "ka",
        metric: "visitors",
        dimension: "route",
        key: "/",
        value: 6,
      }),
      row({
        day: "2026-12-14",
        site: "ka",
        metric: "pageviews",
        dimension: "referrer",
        key: "google.com",
        value: 8,
      }),
      row({
        day: "2026-12-14",
        site: "ka",
        metric: "pageviews",
        dimension: "utm_source",
        key: "newsletter",
        value: 5,
      }),
      row({
        day: "2026-12-14",
        site: "ka",
        metric: "pageviews",
        dimension: "utm_medium",
        key: `newsletter${PAIR_SEP}email`,
        value: 5,
      }),
      row({
        day: "2026-12-14",
        site: "ka",
        metric: "pageviews",
        dimension: "utm_campaign",
        key: `newsletter${PAIR_SEP}launch`,
        value: 4,
      }),
      row({
        day: "2026-12-14",
        site: "ka",
        metric: "pageviews",
        dimension: "route",
        key: "/",
        value: 9,
      }),
      row({
        day: "2026-12-14",
        site: "book",
        metric: "pageviews",
        dimension: "route",
        key: "/",
        value: 4,
      })
    );

    const view = buildTrafficView(rows, { today: "2026-12-14", days: 30 });
    const ka = view.sites.find((site) => site.site === "ka");
    assert.ok(ka);
    assert.equal(view.empty, false);
    assert.equal(ka.visitors, 20 * 7);
    assert.equal(ka.pageviews, 40 * 7);
    assert.equal(ka.visitorsChange?.prior, 10 * 7);
    assert.equal(ka.visitorsChange?.diff, 70);
    assert.equal(ka.visitorsChange?.pct, 100);
    assert.equal(ka.referrers[0]?.label, "google.com");
    assert.equal(ka.referrers.some((item) => item.key === "Others"), false);
    assert.equal(ka.sources[0]?.label, "newsletter");
    assert.equal(ka.sources[0]?.medium, "email");
    assert.equal(ka.sources[0]?.campaign, "launch");
    assert.equal(ka.pages[0]?.key, "/");
    assert.equal(view.chart.length, 30);
    assert.equal(view.chart.at(-1)?.ka, 40);
    assert.equal(bookHome(view), 4);
    const book = view.sites.find((site) => site.site === "book");
    assert.equal(book?.homepagePageviews, 4);
    assert.equal(book?.visitorsChange, null);
    assert.equal(ka.newsletter, 0);
    assert.equal(ka.worksheets, 0);
    assert.equal(view.sites.find((site) => site.site === "refactor")?.newsletter, null);
    assert.equal(view.sites.find((site) => site.site === "refactor")?.worksheets, null);
    assert.equal(view.sites.find((site) => site.site === "toolbox")?.newsletter, null);
    assert.equal(view.sites.find((site) => site.site === "toolbox")?.note?.includes("gtmtools.io"), true);
    assert.equal(view.sites.find((site) => site.site === "toolbox")?.smokeTests?.synced, false);
    assert.equal(view.sites.find((site) => site.site === "college")?.smokeTests, null);
    assert.equal(view.sites.find((site) => site.site === "college")?.waiting, null);
  });
});

function bookHome(view: { sites: Array<{ site: string; homepagePageviews: number | null }> }): number | null {
  return view.sites.find((site) => site.site === "book")?.homepagePageviews ?? null;
}
