import "server-only";

import {
  analyticsUrl,
  readAggregateRows,
  readVisitTotals,
  type AnalyticsQuery,
  type VisitAggregateRow,
  type VisitTotals,
} from "@/lib/site-traffic/query";
import { VERCEL_ANALYTICS_TEAM_ID } from "@/lib/site-traffic/sites";

export type { AnalyticsDimension, AnalyticsQuery, VisitAggregateRow, VisitTotals } from "@/lib/site-traffic/query";

export async function analyticsToken(): Promise<string | null> {
  const { resolveStoredApiKey } = await import("@/lib/integrations/stored-api-key");
  return resolveStoredApiKey("vercel_analytics", "VERCEL_ANALYTICS_TOKEN");
}

async function vercelGet(url: string): Promise<unknown> {
  const token = await analyticsToken();
  if (!token) {
    throw new Error("Paste the Vercel Web Analytics token in Settings.");
  }
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(safeAnalyticsError(response.status, body, token));
  }
  if (!body) return {};
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error(`Vercel Web Analytics returned ${response.status} with a body that was not JSON.`);
  }
}

function safeAnalyticsError(status: number, body: string, token: string): string {
  const cleaned = body.split(token).join("[token]").replace(/\s+/g, " ").trim();
  const detail = cleaned ? ` ${cleaned.slice(0, 240)}` : "";
  return `Vercel Web Analytics returned ${status}.${detail}`;
}

/** One total for a project, optional OData filter. GET /v1/query/web-analytics/visits/count */
export async function countVisits(query: AnalyticsQuery): Promise<VisitTotals> {
  const url = analyticsUrl("count", query, VERCEL_ANALYTICS_TEAM_ID);
  return readVisitTotals(await vercelGet(url));
}

/**
 * Rows grouped by time and/or one breakdown dimension.
 * GET /v1/query/web-analytics/visits/aggregate
 * `by` accepts day, referrerHostname, utmSource, utmMedium, utmCampaign, route, country.
 */
export async function aggregateVisits(query: AnalyticsQuery): Promise<VisitAggregateRow[]> {
  const url = analyticsUrl("aggregate", query, VERCEL_ANALYTICS_TEAM_ID);
  return readAggregateRows(await vercelGet(url));
}
