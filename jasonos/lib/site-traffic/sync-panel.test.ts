import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { siteFaviconCropsTop, siteFaviconUrl } from "./sites.ts";
import { trafficPanelSteps, trafficSyncPatches } from "./sync-panel.ts";

describe("traffic rows in the sync panel", () => {
  it("uses each site's own icon instead of Google's cache", () => {
    assert.equal(
      siteFaviconUrl("collegedashboard.co"),
      "https://collegedashboard.co/icon.png"
    );
    assert.match(siteFaviconUrl("www.refactorsprint.com"), /refaclogo\.png$/);
    assert.equal(siteFaviconUrl("agencytoolbox.ai").includes("google.com"), false);
    assert.match(siteFaviconUrl("kupermanadvisors.com"), /ka-mark-favicon-180\.png$/);
    assert.equal(siteFaviconCropsTop("www.refactorsprint.com"), true);
    assert.equal(siteFaviconCropsTop("collegedashboard.co"), false);
  });

  it("lists each site plus Lossless and Apollo", () => {
    const labels = trafficPanelSteps().map((step) => step.label);
    assert.deepEqual(labels, [
      "Kuperman Advisors",
      "The AI Architect Book",
      "Refactor Sprint",
      "Agency ToolBox",
      "College Dashboard",
      "Lossless",
      "Apollo",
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
        sites: [{ site: "ka", ok: true, rows: 12 }],
      },
      true
    );
    assert.equal(patches.find((row) => row.id === "traffic:ka")?.resultText, "12 rows");
    assert.equal(patches.find((row) => row.id === "traffic:book")?.resultText, "Up to date");
  });
});
