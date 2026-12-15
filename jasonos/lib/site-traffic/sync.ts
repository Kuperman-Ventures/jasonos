import "server-only";

import { etToday } from "@/lib/dates";
import { aggregateVisits } from "@/lib/vercel-analytics";
import { buildSyncRows, type SiteSyncResult } from "@/lib/site-traffic/rows";
import { upsertTrafficRows } from "@/lib/site-traffic/store";

export type SiteTrafficSyncResult = {
  ok: boolean;
  upserted: number;
  sites: SiteSyncResult[];
  error?: string;
};

export async function syncSiteTraffic(today = etToday()): Promise<SiteTrafficSyncResult> {
  if (!process.env.VERCEL_ANALYTICS_TOKEN?.trim()) {
    return {
      ok: false,
      upserted: 0,
      sites: [],
      error: "VERCEL_ANALYTICS_TOKEN is not set",
    };
  }
  const built = await buildSyncRows({ aggregateVisits }, today);
  const upserted = await upsertTrafficRows(built.rows);
  return {
    ok: built.sites.every((site) => site.ok),
    upserted,
    sites: built.sites,
  };
}
