import "server-only";

import { etToday } from "@/lib/dates";
import { fetchVisitorCompanies } from "@/lib/site-traffic/apollo";
import { fetchConversionRows } from "@/lib/site-traffic/conversions";
import { fetchEventRows } from "@/lib/site-traffic/events";
import { resolveStoredApiKey } from "@/lib/integrations/stored-api-key";
import { fetchNewsletter } from "@/lib/site-traffic/newsletter";
import { aggregateVisits, analyticsToken } from "@/lib/vercel-analytics";
import { buildSyncRows, type SiteSyncResult } from "@/lib/site-traffic/rows";
import {
  markGrantInUse,
  upsertNewsletterDays,
  upsertNewsletterIssues,
  upsertTrafficRows,
  upsertVisitorCompanies,
} from "@/lib/site-traffic/store";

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
  const apollo = await syncApollo(today);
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
  const token = await analyticsToken();
  if (!token) {
    return {
      source: "vercel",
      ok: false,
      upserted: 0,
      sites: [],
      error: "Paste the Vercel Web Analytics token in Settings.",
    };
  }
  try {
    const built = await buildSyncRows({ aggregateVisits }, today);
    const conversions = await fetchConversionRows(today, token);
    const events = await fetchEventRows(today, token);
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

async function syncApollo(today: string): Promise<SourceSyncResult> {
  try {
    const apiKey = await resolveStoredApiKey("apollo", "APOLLO_API_KEY");
    const fetched = await fetchVisitorCompanies(today, apiKey);
    if (fetched.error) {
      return { source: "apollo", ok: false, upserted: 0, error: fetched.error };
    }
    const upserted = await upsertVisitorCompanies(fetched.rows);
    if (upserted > 0) {
      try {
        await markGrantInUse("apollo-website-visitors", today);
      } catch (error) {
        console.error(
          "[site-traffic] apollo grant",
          error instanceof Error ? error.message : String(error)
        );
      }
    }
    return { source: "apollo", ok: true, upserted };
  } catch (error) {
    return {
      source: "apollo",
      ok: false,
      upserted: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
