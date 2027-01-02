import { addDaysYmd } from "@/lib/dates";
import {
  num,
  type AnalyticsDimension,
  type AnalyticsQuery,
  type VisitAggregateRow,
} from "@/lib/site-traffic/query";
import { vercelVisitSites, type SiteId, type TrafficSite } from "@/lib/site-traffic/sites";

export const SYNC_DAYS = 7;
export const BREAKDOWN_LIMIT = 25;
export const PAIR_SEP = " :: ";
export const TOTAL_KEY = "total";
export const DIRECT_KEY = "(direct)";

export const METRICS = [
  "visitors",
  "pageviews",
  "newsletter_signups",
  "worksheet_downloads",
  "cta_click",
  "newsletter_signup_success",
  "worksheet_download",
  "inquiry",
  "smoke_test",
] as const;
export type TrafficMetric = (typeof METRICS)[number];

export const DIMENSIONS = [
  "total",
  "referrer",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "route",
  "label",
  "page",
  "file",
] as const;
export type TrafficDimension = (typeof DIMENSIONS)[number];

export type TrafficRow = {
  day: string;
  site: SiteId;
  metric: TrafficMetric;
  dimension: TrafficDimension;
  key: string;
  value: number;
};

export type AnalyticsSource = {
  aggregateVisits(query: AnalyticsQuery): Promise<VisitAggregateRow[]>;
};

export type SiteSyncResult = {
  site: SiteId;
  ok: boolean;
  rows: number;
  error?: string;
  warning?: string;
};

const BREAKDOWNS: {
  by: AnalyticsDimension;
  dimension: TrafficDimension;
  blank: "direct" | "skip" | "root";
}[] = [
  { by: "referrerHostname", dimension: "referrer", blank: "direct" },
  { by: "utmSource", dimension: "utm_source", blank: "skip" },
  { by: "utmMedium", dimension: "utm_medium", blank: "skip" },
  { by: "utmCampaign", dimension: "utm_campaign", blank: "skip" },
  { by: "route", dimension: "route", blank: "root" },
];

export function recentDays(today: string, count: number): string[] {
  const days: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) days.push(addDaysYmd(today, -i));
  return days;
}

export async function buildSyncRows(
  source: AnalyticsSource,
  today: string
): Promise<{ rows: TrafficRow[]; sites: SiteSyncResult[] }> {
  const days = recentDays(today, SYNC_DAYS);
  const settled = await Promise.all(
    vercelVisitSites().map(async (site) => {
      try {
        const flags = { utmSkipped: false };
        const rows = collapse(await rowsForSite(source, site, days, flags));
        return {
          site: site.id,
          ok: true as const,
          rows,
          warning: flags.utmSkipped
            ? "UTM dimensions are not included in this Vercel Web Analytics plan."
            : undefined,
        };
      } catch (error) {
        return {
          site: site.id,
          ok: false as const,
          rows: [] as TrafficRow[],
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })
  );
  return {
    rows: settled.flatMap((result) => result.rows),
    sites: settled.map((result) => ({
      site: result.site,
      ok: result.ok,
      rows: result.rows.length,
      error: result.ok ? undefined : result.error,
      warning: result.ok ? result.warning : undefined,
    })),
  };
}

async function rowsForSite(
  source: AnalyticsSource,
  site: TrafficSite & { projectId: string },
  days: string[],
  flags: { utmSkipped: boolean }
): Promise<TrafficRow[]> {
  const since = days[0];
  const until = days[days.length - 1];
  const totals = await source.aggregateVisits({
    projectId: site.projectId,
    since,
    until,
    filter: site.filter ?? undefined,
    by: ["day"],
  });
  const rows = totals.flatMap((row) =>
    metricRows(site.id, dayFromTimestamp(row.timestamp, until), "total", TOTAL_KEY, row)
  );

  const jobs: Array<() => Promise<TrafficRow[]>> = [];
  for (const day of days) {
    for (const spec of BREAKDOWNS) {
      jobs.push(() =>
        guard(async () => {
          const window = utcDayWindow(day);
          const data = await source.aggregateVisits({
            projectId: site.projectId,
            since: window.since,
            until: window.until,
            filter: site.filter ?? undefined,
            by: [spec.by],
            limit: BREAKDOWN_LIMIT,
          });
          return data.flatMap((row) => {
            const key = dimensionKey(row, spec.by, spec.blank);
            if (!key) return [];
            return metricRows(site.id, day, spec.dimension, key, row);
          });
        }, spec.by.startsWith("utm"), flags)
      );
    }
    jobs.push(() =>
      guard(
        () => pairRows(source, site, day, "utmMedium", "utm_medium"),
        true,
        flags
      )
    );
    jobs.push(() =>
      guard(
        () => pairRows(source, site, day, "utmCampaign", "utm_campaign"),
        true,
        flags
      )
    );
  }

  const breakdowns = await mapPool(jobs, 4, (job) => job());
  return rows.concat(breakdowns.flat());
}

function isUtmPlanError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("payment_required");
}

async function guard(
  fn: () => Promise<TrafficRow[]>,
  utm: boolean,
  flags: { utmSkipped: boolean }
): Promise<TrafficRow[]> {
  try {
    if (utm && flags.utmSkipped) return [];
    return await fn();
  } catch (error) {
    if (utm && isUtmPlanError(error)) {
      flags.utmSkipped = true;
      return [];
    }
    throw error;
  }
}

async function pairRows(
  source: AnalyticsSource,
  site: TrafficSite & { projectId: string },
  day: string,
  field: "utmMedium" | "utmCampaign",
  dimension: TrafficDimension
): Promise<TrafficRow[]> {
  const by: AnalyticsDimension[] = ["utmSource", field];
  const window = utcDayWindow(day);
  const data = await source.aggregateVisits({
    projectId: site.projectId,
    since: window.since,
    until: window.until,
    filter: site.filter ?? undefined,
    by,
    limit: BREAKDOWN_LIMIT,
  });
  return data.flatMap((row) => {
    const sourceName = clean(row.utmSource);
    const other = clean(row[field]);
    if (!sourceName || !other) return [];
    return metricRows(site.id, day, dimension, `${sourceName}${PAIR_SEP}${other}`, row);
  });
}

function metricRows(
  site: SiteId,
  day: string,
  dimension: TrafficDimension,
  key: string,
  row: VisitAggregateRow
): TrafficRow[] {
  return [
    {
      day,
      site,
      metric: "visitors",
      dimension,
      key,
      value: num(row.visitors),
    },
    {
      day,
      site,
      metric: "pageviews",
      dimension,
      key,
      value: num(row.pageviews),
    },
  ];
}

function dimensionKey(
  row: VisitAggregateRow,
  by: AnalyticsDimension,
  blank: "direct" | "skip" | "root"
): string | null {
  const raw =
    by === "referrerHostname"
      ? row.referrerHostname
      : by === "utmSource"
        ? row.utmSource
        : by === "utmMedium"
          ? row.utmMedium
          : by === "utmCampaign"
            ? row.utmCampaign
            : by === "route"
              ? row.route
              : undefined;
  const text = clean(raw);
  if (text) return text.slice(0, 300);
  if (blank === "direct") return DIRECT_KEY;
  if (blank === "root") return "/";
  return null;
}

function clean(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (!text || text === "null" || text === "(none)") return "";
  return text;
}

/**
 * One UTC calendar day for a breakdown that cannot also group by `day`.
 * A date-only `until` equal to `since` is only the first hour, and Vercel
 * rounds `until` up to the next hour. 23:00 UTC therefore lands on the next
 * midnight, the same bucket `by=day` uses.
 */
export function utcDayWindow(day: string): { since: string; until: string } {
  return {
    since: `${day}T00:00:00.000Z`,
    until: `${day}T23:00:00.000Z`,
  };
}

function dayFromTimestamp(timestamp: string | undefined, fallback: string): string {
  if (timestamp && /^\d{4}-\d{2}-\d{2}/.test(timestamp)) return timestamp.slice(0, 10);
  return fallback;
}

function collapse(rows: TrafficRow[]): TrafficRow[] {
  const map = new Map<string, TrafficRow>();
  for (const row of rows) {
    const id = `${row.day}|${row.site}|${row.metric}|${row.dimension}|${row.key}`;
    const prev = map.get(id);
    if (prev) prev.value += row.value;
    else map.set(id, { ...row });
  }
  return [...map.values()];
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Math.min(limit, items.length);
  async function worker() {
    for (;;) {
      const current = next;
      next += 1;
      if (current >= items.length) return;
      results[current] = await fn(items[current]);
    }
  }
  if (workers === 0) return results;
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}
