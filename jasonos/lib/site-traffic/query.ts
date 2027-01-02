/** URL builder for the Vercel Web Analytics query API. No token in the URL. */

export const ANALYTICS_ORIGIN = "https://api.vercel.com";

export const ANALYTICS_DIMENSIONS = [
  "day",
  "referrerHostname",
  "utmSource",
  "utmMedium",
  "utmCampaign",
  "route",
  "country",
] as const;

export type AnalyticsDimension = (typeof ANALYTICS_DIMENSIONS)[number];

export type AnalyticsQuery = {
  projectId: string;
  since?: string;
  until?: string;
  filter?: string;
  by?: AnalyticsDimension[];
  limit?: number;
};

export type VisitTotals = {
  pageviews: number;
  visitors: number;
};

export type VisitAggregateRow = {
  pageviews?: number;
  visitors?: number;
  timestamp?: string;
  referrerHostname?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  route?: string;
  country?: string;
};

export function analyticsUrl(
  kind: "count" | "aggregate",
  query: AnalyticsQuery,
  teamId: string
): string {
  const params = new URLSearchParams();
  params.set("teamId", teamId);
  params.set("projectId", query.projectId);
  if (query.since) params.set("since", query.since);
  if (query.until) params.set("until", query.until);
  if (query.filter) params.set("filter", query.filter);
  if (query.limit != null) params.set("limit", String(query.limit));
  for (const dimension of query.by ?? []) params.append("by", dimension);
  const path =
    kind === "count"
      ? "/v1/query/web-analytics/visits/count"
      : "/v1/query/web-analytics/visits/aggregate";
  return `${ANALYTICS_ORIGIN}${path}?${params.toString()}`;
}

export function readVisitTotals(payload: unknown): VisitTotals {
  const data = record(payload)?.data;
  const row = record(data);
  return {
    pageviews: num(row?.pageviews),
    visitors: num(row?.visitors),
  };
}

export function readAggregateRows(payload: unknown): VisitAggregateRow[] {
  const data = record(payload)?.data;
  if (!Array.isArray(data)) return [];
  return data.filter(isRow);
}

function isRow(value: unknown): value is VisitAggregateRow {
  return Boolean(record(value));
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.round(n));
}
