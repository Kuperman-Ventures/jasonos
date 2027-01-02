import "server-only";

import { getGoogleAccessToken, GOOGLE_ADVISORS } from "@/lib/integrations/google-tokens";
import { recentDays } from "@/lib/site-traffic/rows";
import {
  analyticsEnableLinks,
  analyticsErrorText,
  breakdownRows,
  eventRows,
  GA_RECONNECT,
  measurementIdOf,
  pairRows,
  propertyIdOf,
  totalRows,
  type AnalyticsAccess,
  type GaReport,
} from "@/lib/site-traffic/ga-rows";
import { gaSites, type SiteId } from "@/lib/site-traffic/sites";
import type { TrafficRow } from "@/lib/site-traffic/rows";

const ADMIN = "https://analyticsadmin.googleapis.com/v1beta";
const DATA = "https://analyticsdata.googleapis.com/v1beta";
export const GA_DAYS = 30;

const EVENT_BREAKDOWNS: Array<{
  metric: "cta_click" | "newsletter_signup_success" | "worksheet_download";
  dimension: "label" | "page" | "file";
  param: string;
}> = [
  { metric: "cta_click", dimension: "label", param: "customEvent:label" },
  { metric: "cta_click", dimension: "page", param: "customEvent:page" },
  { metric: "newsletter_signup_success", dimension: "page", param: "customEvent:page" },
  { metric: "worksheet_download", dimension: "file", param: "customEvent:file" },
];

export type GaSiteResult = {
  site: SiteId;
  ok: boolean;
  rows: number;
  error?: string;
  warning?: string;
};

/** Whether Advisors Google can read the two site properties right now. */
export async function checkAnalyticsAccess(): Promise<AnalyticsAccess> {
  const token = await analyticsToken();
  if (!token.ok) {
    return { ok: false, permission: false, message: token.error, links: [] };
  }
  const admin = await googleStatus(
    token.token,
    "https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=1"
  );
  if (admin.status < 200 || admin.status >= 300) {
    return {
      ok: false,
      permission: true,
      message: analyticsErrorText(admin.status, admin.body),
      links: analyticsEnableLinks(admin.body),
    };
  }
  const data = await googleStatus(
    token.token,
    "https://analyticsdata.googleapis.com/v1beta/properties/1:runReport",
    {
      method: "POST",
      body: JSON.stringify({
        dateRanges: [{ startDate: "2026-12-16", endDate: "2026-12-16" }],
        metrics: [{ name: "screenPageViews" }],
      }),
    }
  );
  if (/has not been used|is disabled|SERVICE_DISABLED/i.test(data.body)) {
    return {
      ok: false,
      permission: true,
      message: analyticsErrorText(data.status, data.body),
      links: analyticsEnableLinks(data.body),
    };
  }
  return {
    ok: true,
    permission: true,
    message: "Advisors Google can read Google Analytics. Run Sync now to fill the two site cards.",
    links: [],
  };
}

export async function fetchGaRows(today: string): Promise<{
  rows: TrafficRow[];
  sites: GaSiteResult[];
  error?: string;
}> {
  const token = await analyticsToken();
  if (!token.ok) {
    return {
      rows: [],
      sites: gaSites().map((site) => ({ site: site.id, ok: false, rows: 0, error: token.error })),
      error: token.error,
    };
  }
  try {
    const properties = await propertyIds(token.token);
    const days = recentDays(today, GA_DAYS);
    const sites: GaSiteResult[] = [];
    const rows: TrafficRow[] = [];
    for (const site of gaSites()) {
      const propertyId = properties.get(site.measurementId);
      if (!propertyId) {
        const error = `Google Analytics has no property for ${site.measurementId}.`;
        sites.push({ site: site.id, ok: false, rows: 0, error });
        continue;
      }
      try {
        const built = await rowsForProperty(token.token, propertyId, site.id, days);
        rows.push(...built.rows);
        sites.push({
          site: site.id,
          ok: true,
          rows: built.rows.length,
          warning: built.warning,
        });
      } catch (error) {
        sites.push({
          site: site.id,
          ok: false,
          rows: 0,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const failed = sites.find((site) => !site.ok);
    return { rows, sites, error: failed?.error };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      rows: [],
      sites: gaSites().map((site) => ({ site: site.id, ok: false, rows: 0, error: message })),
      error: message,
    };
  }
}

async function analyticsToken(): Promise<{ ok: true; token: string } | { ok: false; error: string }> {
  const token = await getGoogleAccessToken(GOOGLE_ADVISORS);
  if (!token) {
    return { ok: false, error: "Connect Advisors Google in Settings, then allow Google Analytics." };
  }
  const info = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await info.json().catch(() => null)) as { scope?: string } | null;
  const scope = json?.scope ?? "";
  if (!scope.includes("https://www.googleapis.com/auth/analytics.readonly")) {
    return { ok: false, error: GA_RECONNECT };
  }
  return { ok: true, token };
}

async function propertyIds(token: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  let pageToken = "";
  for (let page = 0; page < 10; page += 1) {
    const url = new URL(`${ADMIN}/accountSummaries`);
    url.searchParams.set("pageSize", "200");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const payload = await googleJson(token, url.toString());
    const accounts = Array.isArray(payload.accountSummaries) ? payload.accountSummaries : [];
    for (const account of accounts) {
      const properties = Array.isArray(record(account)?.propertySummaries)
        ? (record(account)?.propertySummaries as unknown[])
        : [];
      for (const property of properties) {
        const id = propertyIdOf(text(record(property)?.property) ?? undefined);
        if (!id) continue;
        const streams = await googleJson(token, `${ADMIN}/properties/${id}/dataStreams`);
        const list = Array.isArray(streams.dataStreams) ? streams.dataStreams : [];
        for (const stream of list) {
          const measurement = measurementIdOf(stream);
          if (measurement) found.set(measurement, id);
        }
      }
    }
    pageToken = text(payload.nextPageToken) ?? "";
    if (!pageToken) break;
  }
  return found;
}

async function rowsForProperty(
  token: string,
  propertyId: string,
  site: SiteId,
  days: string[]
): Promise<{ rows: TrafficRow[]; warning?: string }> {
  const since = days[0];
  const until = days[days.length - 1];
  const totals = await runReport(token, propertyId, since, until, ["date"], ["totalUsers", "screenPageViews"]);
  const referrers = await runReport(token, propertyId, since, until, ["date", "pageReferrer"], ["totalUsers", "screenPageViews"]);
  const pages = await runReport(token, propertyId, since, until, ["date", "pagePath"], ["totalUsers", "screenPageViews"]);
  const sources = await runReport(token, propertyId, since, until, ["date", "sessionSource"], ["totalUsers", "screenPageViews"]);
  const mediums = await runReport(
    token,
    propertyId,
    since,
    until,
    ["date", "sessionSource", "sessionMedium"],
    ["totalUsers", "screenPageViews"]
  );
  const campaigns = await runReport(
    token,
    propertyId,
    since,
    until,
    ["date", "sessionSource", "sessionCampaignName"],
    ["totalUsers", "screenPageViews"]
  );
  const events = await runReport(token, propertyId, since, until, ["date", "eventName"], ["eventCount"]);
  const rows = [
    ...totalRows(site, totals, days),
    ...breakdownRows(site, referrers, days, "pageReferrer", "referrer", "direct"),
    ...breakdownRows(site, pages, days, "pagePath", "route", "root"),
    ...breakdownRows(site, sources, days, "sessionSource", "utm_source", "skip"),
    ...pairRows(site, mediums, days, "sessionMedium", "utm_medium"),
    ...pairRows(site, campaigns, days, "sessionCampaignName", "utm_campaign"),
    ...eventRows(site, events, days, "cta_click", "total", null),
    ...eventRows(site, events, days, "newsletter_signup_success", "total", null),
    ...eventRows(site, events, days, "worksheet_download", "total", null),
  ];
  let warning: string | undefined;
  for (const breakdown of EVENT_BREAKDOWNS) {
    try {
      const report = await runReport(
        token,
        propertyId,
        since,
        until,
        ["date", "eventName", breakdown.param],
        ["eventCount"]
      );
      rows.push(...eventRows(site, report, days, breakdown.metric, breakdown.dimension, breakdown.param));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/not a valid dimension|customEvent/i.test(message)) {
        warning = "Google Analytics has not registered the event labels, so those splits are empty.";
        continue;
      }
      throw error;
    }
  }
  return { rows, warning };
}

async function runReport(
  token: string,
  propertyId: string,
  since: string,
  until: string,
  dimensions: string[],
  metrics: string[]
): Promise<GaReport> {
  const payload = await googleJson(token, `${DATA}/properties/${propertyId}:runReport`, {
    method: "POST",
    body: JSON.stringify({
      dateRanges: [{ startDate: since, endDate: until }],
      dimensions: dimensions.map((name) => ({ name })),
      metrics: metrics.map((name) => ({ name })),
      limit: 10000,
    }),
  });
  return payload as GaReport;
}

async function googleJson(
  token: string,
  url: string,
  init?: { method?: string; body?: string }
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
    body: init?.body,
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.text();
  if (response.status === 401 || response.status === 403) {
    throw new Error(analyticsErrorText(response.status, body.split(token).join("[token]")));
  }
  if (!response.ok) {
    const cleaned = body.split(token).join("[token]").replace(/\s+/g, " ").trim();
    throw new Error(`Google Analytics returned ${response.status}.${cleaned ? ` ${cleaned.slice(0, 220)}` : ""}`);
  }
  if (!body) return {};
  const parsed = JSON.parse(body) as unknown;
  return record(parsed) ?? {};
}

async function googleStatus(
  token: string,
  url: string,
  init?: { method?: string; body?: string }
): Promise<{ status: number; body: string }> {
  const response = await fetch(url, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
    body: init?.body,
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await response.text()).split(token).join("[token]");
  return { status: response.status, body };
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
