import "server-only";

import { etToday } from "@/lib/dates";
import { fetchConversionRows } from "@/lib/site-traffic/conversions";
import { fetchEventRows } from "@/lib/site-traffic/events";
import { resolveStoredApiKey } from "@/lib/integrations/stored-api-key";
import { fetchNewsletter } from "@/lib/site-traffic/newsletter";
import { aggregateVisits } from "@/lib/vercel-analytics";
import { buildSyncRows, type SiteSyncResult } from "@/lib/site-traffic/rows";
import {
  markGrantInUse,
  upsertNewsletterDays,
  upsertNewsletterIssues,
  upsertTrafficRows,
} from "@/lib/site-traffic/store";

export const APOLLO_SKIP =
  "Apollo's API can look up one company you already know. It does not list the companies that visited the site, so no visitor rows were pulled.";

export type SourceName = "vercel" | "beehiiv" | "apollo";

export type SourceSyncResult = {
  source: SourceName;
  ok: boolean;
  upserted: number;
  error?: string;
  note?: string;
  skipped?: string;
};

export type SiteTrafficSyncResult = {
  ok: boolean;
  upserted: number;
  sites: SiteSyncResult[];
  sources: SourceSyncResult[];
  error?: string;
};

export async function syncSiteTraffic(today = etToday()): Promise<SiteTrafficSyncResult> {
  const vercel = await syncVercel(today);
  const beehiiv = await syncBeehiiv(today);
  const apollo: SourceSyncResult = {
    source: "apollo",
    ok: true,
    upserted: 0,
    skipped: APOLLO_SKIP,
  };
  const sources = [vercel, beehiiv, apollo];
  return {
    ok: sources.every((source) => source.ok),
    upserted: sources.reduce((sum, source) => sum + source.upserted, 0),
    sites: vercel.sites,
    sources,
  };
}

async function syncVercel(
  today: string
): Promise<SourceSyncResult & { sites: SiteSyncResult[] }> {
  if (!process.env.VERCEL_ANALYTICS_TOKEN?.trim()) {
    return {
      source: "vercel",
      ok: false,
      upserted: 0,
      sites: [],
      error: "VERCEL_ANALYTICS_TOKEN is not set",
    };
  }
  try {
    const built = await buildSyncRows({ aggregateVisits }, today);
    const conversions = await fetchConversionRows(today);
    const events = await fetchEventRows(today);
    const upserted = await upsertTrafficRows([
      ...built.rows,
      ...conversions.rows,
      ...events.rows,
    ]);
    const sites = built.sites.map((site) =>
      conversions.warning && (site.site === "ka" || site.site === "book")
        ? { ...site, warning: site.warning ?? conversions.warning }
        : site
    );
    const siteError = sites.find((site) => site.error)?.error;
    return {
      source: "vercel",
      ok: sites.every((site) => site.ok) && !events.error,
      upserted,
      sites,
      error: events.error ?? siteError,
      note: conversions.warning,
    };
  } catch (error) {
    return {
      source: "vercel",
      ok: false,
      upserted: 0,
      sites: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function syncBeehiiv(today: string): Promise<SourceSyncResult> {
  try {
    const apiKey = await resolveStoredApiKey("beehiiv", "BEEHIIV_API_KEY");
    const fetched = await fetchNewsletter(today, apiKey);
    if (fetched.error) {
      return { source: "beehiiv", ok: false, upserted: 0, error: fetched.error };
    }
    const days = await upsertNewsletterDays(
      fetched.days.map((row) => ({
        day: row.day,
        subscribersTotal: row.subscribersTotal,
        subscribersNew: row.subscribersNew,
        subscribersUnsubscribed: row.subscribersUnsubscribed,
      }))
    );
    const issues = await upsertNewsletterIssues(
      fetched.issues.map((row) => ({
        postId: row.postId,
        title: row.title,
        sentAt: row.sentAt,
        recipients: row.recipients,
        opens: row.opens,
        uniqueOpens: row.uniqueOpens,
        clicks: row.clicks,
        uniqueClicks: row.uniqueClicks,
        webViews: row.webViews,
        utmCampaign: row.utmCampaign,
      }))
    );
    try {
      await markGrantInUse("beehiiv-lossless", today);
    } catch (error) {
      console.error(
        "[site-traffic] beehiiv grant",
        error instanceof Error ? error.message : String(error)
      );
    }
    return {
      source: "beehiiv",
      ok: true,
      upserted: days + issues,
      note: fetched.note,
    };
  } catch (error) {
    return {
      source: "beehiiv",
      ok: false,
      upserted: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
