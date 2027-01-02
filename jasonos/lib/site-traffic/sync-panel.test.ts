import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { siteFaviconUrl } from "./sites.ts";
import { trafficPanelSteps, trafficSyncPatches } from "./sync-panel.ts";

describe("traffic rows in the sync panel", () => {
  it("uses each site's own icon instead of Google's cache", () => {
    assert.equal(siteFaviconUrl("collegedashboard.co"), "/traffic-marks/college.png");
    assert.equal(siteFaviconUrl("www.refactorsprint.com"), "/traffic-marks/refactor.png");
    assert.equal(siteFaviconUrl("agencytoolbox.ai"), "/traffic-marks/toolbox.png");
    assert.equal(siteFaviconUrl("kupermanadvisors.com"), "/traffic-marks/ka.png");
  });

  it("lists each site plus Lossless, Apollo, and smoke tests", () => {
    const labels = trafficPanelSteps().map((step) => step.label);
    assert.deepEqual(labels, [
      "Kuperman Advisors",
      "The AI Architect Book",
      "Refactor Sprint",
      "Agency ToolBox",
      "College Dashboard",
      "Lossless",
      "Apollo",
      "Smoke tests",
    ]);
  });

  it("marks every site when the Vercel token is missing and keeps Apollo's missing list short", () => {
    const patches = trafficSyncPatches(
      {
        sources: [
          { source: "vercel", ok: false, error: "Paste the Vercel Web Analytics token in Settings." },
          { source: "beehiiv", ok: true, upserted: 20 },
          {
            source: "apollo",
            ok: false,
            error: 'Apollo website visitors returned 400. {"error":"Missing one or more required parameters"}',
          },
        ],
        sites: [],
      },
      true
    );
    assert.equal(patches.find((row) => row.id === "traffic:college")?.resultText, "Needs the Vercel token");
    assert.equal(patches.find((row) => row.id === "traffic:toolbox")?.status, "failed");
    assert.equal(patches.find((row) => row.id === "traffic:beehiiv")?.resultText, "20 rows");
    assert.equal(patches.find((row) => row.id === "traffic:apollo")?.resultText, "No company list");
  });

  it("uses the row count when a site syncs", () => {
    const patches = trafficSyncPatches(
      {
        sources: [
          { source: "vercel", ok: true },
          { source: "beehiiv", ok: true, note: "Beehiiv does not return the day someone unsubscribed, so that column is empty." },
          { source: "apollo", ok: true, upserted: 0 },
        ],
        sites: [
          {
            site: "ka",
            ok: true,
            rows: 12,
            warning: "UTM dimensions are not included in this Vercel Web Analytics plan.",
          },
        ],
      },
      true
    );
    assert.equal(patches.find((row) => row.id === "traffic:ka")?.resultText, "12 rows");
    assert.equal(patches.find((row) => row.id === "traffic:book")?.resultText, "Up to date");
    assert.equal(patches.find((row) => row.id === "traffic:beehiiv")?.resultText, "0 rows");
  });

  it("names a blocked Analytics read instead of a cut-off refusal", () => {
    const patches = trafficSyncPatches(
      {
        sources: [
          {
            source: "ga",
            ok: false,
            error:
              "Google Analytics Admin API is turned off for the JasonOS Google project. Turn it on, wait a few minutes, then run Sync now.",
          },
        ],
        sites: [
          {
            site: "ka",
            ok: false,
            error:
              "Google Analytics Admin API is turned off for the JasonOS Google project. Turn it on, wait a few minutes, then run Sync now.",
          },
        ],
      },
      true
    );
    assert.equal(patches.find((row) => row.id === "traffic:ka")?.resultText, "Turn on the Analytics APIs");
  });

  it("shows how many watch accounts were checked", () => {
    const patches = trafficSyncPatches(
      {
        sources: [{ source: "apollo", ok: true, upserted: 1, note: "4 checked, 1 visited" }],
        sites: [],
      },
      true
    );
    assert.equal(patches.find((row) => row.id === "traffic:apollo")?.resultText, "4 checked, 1 visited");
    assert.equal(trafficPanelSteps().find((step) => step.id === "traffic:apollo")?.detail, "Website watch list");
  });
});
