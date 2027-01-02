import { num } from "@/lib/site-traffic/query";
import { SYNC_DAYS, recentDays, type TrafficDimension, type TrafficMetric, type TrafficRow } from "@/lib/site-traffic/rows";
import { vercelVisitSites, VERCEL_ANALYTICS_TEAM_ID, type SiteId } from "@/lib/site-traffic/sites";

const ORIGIN = "https://api.vercel.com";

/** Custom events the marketing sites send, and the prop each one is split by. */
export const EVENT_BREAKDOWNS: {
  metric: TrafficMetric;
  dimension: TrafficDimension;
  prop: string;
}[] = [
  { metric: "cta_click", dimension: "label", prop: "label" },
  { metric: "cta_click", dimension: "page", prop: "page" },
  { metric: "newsletter_signup_success", dimension: "page", prop: "page" },
  { metric: "worksheet_download", dimension: "file", prop: "file" },
];

export function eventRows(
  site: SiteId,
  metric: TrafficMetric,
  dimension: TrafficDimension,
  payload: unknown,
  allowedDays: string[]
): TrafficRow[] {
  const data = record(payload)?.data;
  if (!Array.isArray(data)) return [];
  const rows: TrafficRow[] = [];
  for (const item of data) {
    const row = record(item);
    if (!row) continue;
    const key = eventKey(row.eventData);
    if (!key) continue;
    const day = typeof row.timestamp === "string" ? row.timestamp.slice(0, 10) : "";
    if (!allowedDays.includes(day)) continue;
    rows.push({
      day,
      site,
      metric,
      dimension,
      key,
      value: num(row.count),
    });
  }
  return rows;
}

export async function fetchEventRows(
  today: string,
  token: string | null
): Promise<{ rows: TrafficRow[]; error?: string }> {
  const key = token?.trim();
  if (!key) {
    return { rows: [], error: "Paste the Vercel Web Analytics token in Settings." };
  }
  const days = recentDays(today, SYNC_DAYS);
  const since = days[0];
  const until = days[days.length - 1];
  try {
    const batches = await Promise.all(
      vercelVisitSites().flatMap((site) =>
        EVENT_BREAKDOWNS.map(async (breakdown) => {
          const filter = site.filter
            ? `eventName eq '${breakdown.metric}' and ${site.filter}`
            : `eventName eq '${breakdown.metric}'`;
          const payload = await getEvents(key, {
            projectId: site.projectId,
            since,
            until,
            filter,
            by: ["day", `eventData/${breakdown.prop}`],
          });
          return eventRows(site.id, breakdown.metric, breakdown.dimension, payload, days);
        })
      )
    );
    return { rows: batches.flat() };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { rows: [], error: message };
  }
}

async function getEvents(
  token: string,
  query: { projectId: string; since: string; until: string; filter: string; by: string[] }
): Promise<unknown> {
  const params = new URLSearchParams();
  params.set("teamId", VERCEL_ANALYTICS_TEAM_ID);
  params.set("projectId", query.projectId);
  params.set("since", query.since);
  params.set("until", query.until);
  params.set("filter", query.filter);
  params.set("limit", "100");
  for (const dimension of query.by) params.append("by", dimension);
  const response = await fetch(
    `${ORIGIN}/v1/query/web-analytics/events/aggregate?${params.toString()}`,
    {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    }
  );
  const body = await response.text();
  if (!response.ok) {
    const cleaned = body.split(token).join("[token]").replace(/\s+/g, " ").trim();
    throw new Error(`Vercel custom events returned ${response.status}.${cleaned ? ` ${cleaned.slice(0, 240)}` : ""}`);
  }
  if (!body) return {};
  return JSON.parse(body) as unknown;
}

function eventKey(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text === "Others" || text === "(none)" || text === "null") return "";
  return text;
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
