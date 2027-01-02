import "server-only";

import { etToday } from "@/lib/dates";
import {
  collectWatchAccounts,
  readVisitorVerdict,
  VISITOR_DELAY_MS,
  type VisitorCompanyRow,
} from "@/lib/site-traffic/apollo";
import { fetchConversionRows } from "@/lib/site-traffic/conversions";
import { fetchEventRows } from "@/lib/site-traffic/events";
import { resolveStoredApiKey } from "@/lib/integrations/stored-api-key";
import { fetchNewsletter } from "@/lib/site-traffic/newsletter";
import { aggregateVisits, analyticsToken } from "@/lib/vercel-analytics";
import { buildSyncRows, type SiteSyncResult } from "@/lib/site-traffic/rows";
import {
  markGrantInUse,
  markWatchChecked,
  replaceWatchAccounts,
  upsertNewsletterDays,
  upsertNewsletterIssues,
  upsertTrafficRows,
  upsertVisitorCompanies,
  watchAccountsDue,
} from "@/lib/site-traffic/store";

export type SourceName = "vercel" | "ga" | "beehiiv" | "apollo" | "smoke";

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
  const ga = await syncGa(today);
  const vercel = await syncVercel(today);
  const beehiiv = await syncBeehiiv(today);
  const apollo = await syncApollo(today);
  const smoke = await syncSmoke(today);
  const sources = [ga, vercel, beehiiv, apollo, smoke];
  return {
    ok: sources.every((source) => source.ok),
    upserted: sources.reduce((sum, source) => sum + source.upserted, 0),
    sites: [...ga.sites, ...vercel.sites],
    sources,
  };
}

async function syncGa(today: string): Promise<SourceSyncResult & { sites: SiteSyncResult[] }> {
  try {
    const { fetchGaRows } = await import("@/lib/site-traffic/ga");
    const { clearGaVisitRows, gaSyncSucceeded, replaceGaVisitRows } = await import("@/lib/site-traffic/store");
    const fetched = await fetchGaRows(today);
    if (fetched.sites.every((site) => site.ok) && fetched.rows.length) {
      const upserted = await replaceGaVisitRows(fetched.rows);
      await markGaGrant(today);
      return { source: "ga", ok: true, upserted, sites: fetched.sites };
    }
    if (!(await gaSyncSucceeded())) await clearGaVisitRows();
    const error = fetched.error || "Google Analytics did not return the two site properties.";
    return { source: "ga", ok: false, upserted: 0, sites: fetched.sites, error };
  } catch (error) {
    return {
      source: "ga",
      ok: false,
      upserted: 0,
      sites: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function markGaGrant(today: string): Promise<void> {
  try {
    await markGrantInUse("google-analytics-sites", today);
  } catch (error) {
    console.error("[site-traffic] ga grant", error instanceof Error ? error.message : String(error));
  }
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
    if (!apiKey) {
      return {
        source: "apollo",
        ok: false,
        upserted: 0,
        error: "Paste an Apollo API key in Settings.",
      };
    }
    const collected = await collectWatchAccounts(apiKey);
    if (collected.error) {
      return finishApollo({ source: "apollo", ok: false, upserted: 0, error: collected.error });
    }
    await replaceWatchAccounts(collected.accounts);
    const due = await watchAccountsDue(today);
    const hits: VisitorCompanyRow[] = [];
    const checked: string[] = [];
    const logged = new Set<string>();
    let rateLimited = false;
    for (let index = 0; index < due.length; index += 1) {
      if (index > 0) await delay(VISITOR_DELAY_MS);
      const account = due[index];
      if (!account.organizationId) {
        warnOnce(logged, "An Apollo account has no organization id, so it was skipped.");
        checked.push(account.apolloAccountId);
        continue;
      }
      const verdict = await readVisitorVerdict(
        apiKey,
        {
          apolloAccountId: account.apolloAccountId,
          organizationId: account.organizationId,
          name: account.name,
          domain: account.domain,
          industry: account.industry,
          employeeCount: account.employeeCount,
          labels: account.labels,
        },
        today
      );
      if (verdict.kind === "stop" && /rate limit/i.test(verdict.message)) {
        console.warn("[site-traffic] apollo", verdict.message);
        rateLimited = true;
        break;
      }
      if (verdict.kind === "stop") {
        if (checked.length) await markWatchChecked(checked, today);
        if (hits.length) await upsertVisitorCompanies(hits);
        return finishApollo({ source: "apollo", ok: false, upserted: hits.length, error: verdict.message });
      }
      if (verdict.kind === "error") {
        warnOnce(logged, verdict.message);
      } else if (verdict.kind === "hit") {
        hits.push(verdict.row);
      }
      checked.push(account.apolloAccountId);
    }
    if (checked.length) await markWatchChecked(checked, today);
    const upserted = hits.length ? await upsertVisitorCompanies(hits) : 0;
    if (checked.length) await rememberApolloGrant(today);
    const listSize = collected.accounts.length;
    const note = rateLimited
      ? `${checked.length}/${listSize}, rate limit`
      : due.length === 0
        ? `${listSize} already checked`
        : `${checked.length} checked, ${upserted} visited`;
    console.info("[site-traffic] apollo", note);
    return finishApollo({ source: "apollo", ok: true, upserted, note });
  } catch (error) {
    return finishApollo({
      source: "apollo",
      ok: false,
      upserted: 0,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function syncSmoke(today: string): Promise<SourceSyncResult> {
  try {
    const { fetchSmokeRows } = await import("@/lib/site-traffic/smoke");
    const fetched = await fetchSmokeRows(today);
    if (fetched.error) {
      return { source: "smoke", ok: false, upserted: 0, error: fetched.error };
    }
    const upserted = await upsertTrafficRows(fetched.rows);
    try {
      await markGrantInUse("gtmtools-smoke-tests", today);
    } catch (error) {
      console.error("[site-traffic] smoke grant", error instanceof Error ? error.message : String(error));
    }
    return {
      source: "smoke",
      ok: true,
      upserted,
      note: "Smoke-test runs are labeled on Agency ToolBox and are not added to the visitor count.",
    };
  } catch (error) {
    return {
      source: "smoke",
      ok: false,
      upserted: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function finishApollo(result: SourceSyncResult): Promise<SourceSyncResult> {
  try {
    const { maintainApolloWatch } = await import("@/lib/apollo-watch");
    await maintainApolloWatch();
  } catch (error) {
    console.warn("[apollo-watch]", error instanceof Error ? error.message : String(error));
  }
  return result;
}

function warnOnce(seen: Set<string>, message: string): void {
  if (seen.has(message)) return;
  seen.add(message);
  console.warn("[site-traffic] apollo", message);
}

async function rememberApolloGrant(today: string): Promise<void> {
  try {
    await markGrantInUse("apollo-website-visitors", today);
  } catch (error) {
    console.error(
      "[site-traffic] apollo grant",
      error instanceof Error ? error.message : String(error)
    );
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
