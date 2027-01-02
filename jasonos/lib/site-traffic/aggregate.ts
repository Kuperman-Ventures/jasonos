import { addDaysYmd } from "@/lib/dates";
import { TRAFFIC_EMPTY_MESSAGE } from "@/lib/site-traffic/copy";
import {
  DIRECT_KEY,
  PAIR_SEP,
  TOTAL_KEY,
  recentDays,
  type TrafficDimension,
  type TrafficMetric,
  type TrafficRow,
} from "@/lib/site-traffic/rows";
import { smokeHeadline, type SmokeHeadline } from "@/lib/site-traffic/smoke-rows";
import { SITE_IDS, TRAFFIC_SITES, type SiteId } from "@/lib/site-traffic/sites";

export { TRAFFIC_EMPTY_MESSAGE };

export type TrafficChange = {
  diff: number;
  pct: number | null;
  prior: number;
};

export type TrafficRank = {
  key: string;
  label: string;
  value: number;
};

export type TrafficSourceRank = TrafficRank & {
  medium: string | null;
  campaign: string | null;
};

export type TrafficSiteView = {
  site: SiteId;
  label: string;
  host: string;
  visitors: number;
  pageviews: number;
  visitorsChange: TrafficChange | null;
  pageviewsChange: TrafficChange | null;
  referrers: TrafficRank[];
  sources: TrafficSourceRank[];
  pages: TrafficRank[];
  /** Book homepage page views. Null on every other site. */
  homepagePageviews: number | null;
  /** Null where this site has no signup or download count. */
  newsletter: number | null;
  newsletterChange: TrafficChange | null;
  worksheets: number | null;
  worksheetsChange: TrafficChange | null;
  collecting: boolean;
  waiting: string | null;
  note: string | null;
  /** Agency ToolBox smoke-test runs. Null on every other site. */
  smokeTests: SmokeHeadline | null;
};

export type TrafficChartPoint = { day: string } & Record<SiteId, number>;

export type TrafficView = {
  empty: boolean;
  today: string;
  days: number;
  chart: TrafficChartPoint[];
  sites: TrafficSiteView[];
};

const HEADLINE_DAYS = 7;
const DEFAULT_DAYS = 30;
const MAX_DAYS = 90;

export function buildTrafficView(
  rows: TrafficRow[],
  options: { today: string; days?: number; site?: SiteId; empty?: boolean }
): TrafficView {
  const days = clamp(options.days ?? DEFAULT_DAYS, 1, MAX_DAYS);
  const headline = Math.min(HEADLINE_DAYS, days);
  const today = options.today;
  const listFrom = addDaysYmd(today, -(days - 1));
  const headlineFrom = addDaysYmd(today, -(headline - 1));
  const priorTo = addDaysYmd(headlineFrom, -1);
  const priorFrom = addDaysYmd(priorTo, -(headline - 1));
  const sites = TRAFFIC_SITES.filter((site) => !options.site || site.id === options.site);
  const ga = (id: SiteId) => TRAFFIC_SITES.find((site) => site.id === id)?.source === "ga";
  const scoped = options.site ? rows.filter((row) => row.site === options.site) : rows;

  return {
    empty: options.empty ?? scoped.length === 0,
    today,
    days,
    chart: recentDays(today, days).map((day) => chartPoint(day, rows, ga)),
    sites: sites.map((site) => {
      const visitors = sumTotal(rows, site.id, "visitors", headlineFrom, today);
      const pageviews = sumTotal(rows, site.id, "pageviews", headlineFrom, today);
      const priorVisitors = sumTotal(rows, site.id, "visitors", priorFrom, priorTo);
      const priorPageviews = sumTotal(rows, site.id, "pageviews", priorFrom, priorTo);
      const rankMetric = site.source === "ga" ? "pageviews" : "visitors";
      const sources = top(rows, site.id, "utm_source", listFrom, today, rankMetric).map((rank) => ({
        ...rank,
        medium: topPair(rows, site.id, "utm_medium", rank.key, listFrom, today, rankMetric),
        campaign: topPair(rows, site.id, "utm_campaign", rank.key, listFrom, today, rankMetric),
      }));
      const conversions = site.conversions;
      const newsletter = conversions
        ? sumTotal(rows, site.id, "newsletter_signups", headlineFrom, today)
        : null;
      const priorNewsletter = conversions
        ? sumTotal(rows, site.id, "newsletter_signups", priorFrom, priorTo)
        : null;
      const worksheets = conversions
        ? sumTotal(rows, site.id, "worksheet_downloads", headlineFrom, today)
        : null;
      const priorWorksheets = conversions
        ? sumTotal(rows, site.id, "worksheet_downloads", priorFrom, priorTo)
        : null;
      return {
        site: site.id,
        label: site.label,
        host: site.host,
        visitors: visitors.value,
        pageviews: pageviews.value,
        visitorsChange: change(visitors, priorVisitors),
        pageviewsChange: change(pageviews, priorPageviews),
        newsletter: newsletter ? newsletter.value : null,
        newsletterChange: newsletter && priorNewsletter ? change(newsletter, priorNewsletter) : null,
        worksheets: worksheets ? worksheets.value : null,
        worksheetsChange: worksheets && priorWorksheets ? change(worksheets, priorWorksheets) : null,
        referrers: top(rows, site.id, "referrer", listFrom, today, rankMetric).map((rank) => ({
          ...rank,
          label: rank.key === DIRECT_KEY ? "Direct" : rank.label,
        })),
        sources,
        pages: top(rows, site.id, "route", listFrom, today, rankMetric),
        homepagePageviews:
          site.id === "book" ? routePageviews(rows, "book", "/", headlineFrom, today) : null,
        collecting: site.projectId != null,
        waiting: site.waiting,
        note: site.note,
        smokeTests: site.id === "toolbox" ? smokeHeadline(rows, headlineFrom, today) : null,
      };
    }),
  };
}

function chartPoint(
  day: string,
  rows: TrafficRow[],
  ga: (id: SiteId) => boolean
): TrafficChartPoint {
  const point = { day } as TrafficChartPoint;
  for (const site of SITE_IDS) {
    point[site] = dayTotal(rows, site, ga(site) ? "pageviews" : "visitors", day);
  }
  return point;
}

function routePageviews(
  rows: TrafficRow[],
  site: SiteId,
  path: string,
  from: string,
  to: string
): number {
  let value = 0;
  for (const row of rows) {
    if (row.site !== site || row.metric !== "pageviews" || row.dimension !== "route") continue;
    if (row.key !== path) continue;
    if (row.day < from || row.day > to) continue;
    value += row.value;
  }
  return value;
}

function dayTotal(rows: TrafficRow[], site: SiteId, metric: TrafficMetric, day: string): number {
  return sumTotal(rows, site, metric, day, day).value;
}

function sumTotal(
  rows: TrafficRow[],
  site: SiteId,
  metric: TrafficMetric,
  from: string,
  to: string
): { value: number; hasRows: boolean } {
  let value = 0;
  let hasRows = false;
  for (const row of rows) {
    if (row.site !== site || row.metric !== metric || row.dimension !== "total") continue;
    if (row.key !== TOTAL_KEY && row.key !== "") continue;
    if (row.day < from || row.day > to) continue;
    hasRows = true;
    value += row.value;
  }
  return { value, hasRows };
}

function change(
  current: { value: number; hasRows: boolean },
  prior: { value: number; hasRows: boolean }
): TrafficChange | null {
  if (!prior.hasRows) return null;
  const diff = current.value - prior.value;
  return {
    diff,
    pct: prior.value === 0 ? null : Math.round((diff / prior.value) * 100),
    prior: prior.value,
  };
}

function top(
  rows: TrafficRow[],
  site: SiteId,
  dimension: TrafficDimension,
  from: string,
  to: string,
  metric: TrafficMetric = "visitors"
): TrafficRank[] {
  const sums = new Map<string, number>();
  for (const row of rows) {
    if (row.site !== site || row.metric !== metric || row.dimension !== dimension) continue;
    if (row.day < from || row.day > to) continue;
    if (row.key.includes(PAIR_SEP)) continue;
    sums.set(row.key, (sums.get(row.key) ?? 0) + row.value);
  }
  let entries = [...sums.entries()];
  const named = entries.filter(([key]) => key !== "Others");
  if (named.length) entries = named;
  return entries
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([key, value]) => ({ key, label: key, value }));
}

function topPair(
  rows: TrafficRow[],
  site: SiteId,
  dimension: "utm_medium" | "utm_campaign",
  source: string,
  from: string,
  to: string,
  metric: TrafficMetric = "visitors"
): string | null {
  const prefix = `${source}${PAIR_SEP}`;
  const sums = new Map<string, number>();
  for (const row of rows) {
    if (row.site !== site || row.metric !== metric || row.dimension !== dimension) continue;
    if (row.day < from || row.day > to) continue;
    if (!row.key.startsWith(prefix)) continue;
    const name = row.key.slice(prefix.length);
    if (!name) continue;
    sums.set(name, (sums.get(name) ?? 0) + row.value);
  }
  let best: string | null = null;
  let bestValue = -1;
  for (const [name, value] of sums) {
    if (value > bestValue) {
      best = name;
      bestValue = value;
    }
  }
  return best;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}
