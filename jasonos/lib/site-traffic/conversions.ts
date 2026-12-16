import { easternDayBounds, etYmd } from "@/lib/dates";
import { recentDays, TOTAL_KEY, type TrafficRow } from "@/lib/site-traffic/rows";
import { VERCEL_ANALYTICS_TEAM_ID, type SiteId } from "@/lib/site-traffic/sites";

/** Last 7 days plus the prior 7, so the dashboard can compare weeks. */
export const CONVERSION_DAYS = 14;

const ADVISORS_PROJECT = "prj_fAAZE7MpwJqFD6P51ZswYK1n18jW";

export type RequestEvent = {
  timestamp?: string;
  requestPath?: string;
  requestHostname?: string;
  requestMethod?: string;
  httpStatus?: number;
};

export function logsToken(): string | null {
  const token =
    process.env.VERCEL_ANALYTICS_TOKEN?.trim() || process.env.VERCEL_TOKEN?.trim();
  return token || null;
}

export function siteForRequest(host: string, path: string): "ka" | "book" | null {
  const name = host.toLowerCase().replace(/^www\./, "");
  const clean = pathOnly(path);
  if (name === "theaiarchitectbook.com" || clean === "/book" || clean.startsWith("/book/")) {
    return "book";
  }
  if (name === "kupermanadvisors.com") return "ka";
  return null;
}

export function isNewsletterSignup(event: RequestEvent): boolean {
  return (
    event.requestMethod === "POST" &&
    event.httpStatus === 200 &&
    pathOnly(event.requestPath ?? "") === "/api/newsletter"
  );
}

export function isWorksheetDownload(event: RequestEvent): boolean {
  if (event.requestMethod !== "GET" || event.httpStatus !== 200) return false;
  const path = pathOnly(event.requestPath ?? "");
  return path.startsWith("/downloads/") && path.toLowerCase().endsWith(".pdf");
}

export function isInquiry(event: RequestEvent): boolean {
  return (
    event.requestMethod === "POST" &&
    event.httpStatus === 200 &&
    pathOnly(event.requestPath ?? "") === "/api/contact"
  );
}

/**
 * Daily totals for the two marketing sites. Days with no matching requests
 * are stored as zero so the prior week can show a real comparison.
 */
export function conversionRows(events: RequestEvent[], today: string): TrafficRow[] {
  const days = recentDays(today, CONVERSION_DAYS);
  const counts = new Map<string, number>();
  for (const day of days) {
    for (const site of ["ka", "book"] as const) {
      counts.set(id(day, site, "newsletter_signups"), 0);
      counts.set(id(day, site, "worksheet_downloads"), 0);
      counts.set(id(day, site, "inquiry"), 0);
    }
  }
  for (const event of events) {
    const day = event.timestamp ? etYmd(event.timestamp) : "";
    if (!days.includes(day)) continue;
    const site = siteForRequest(event.requestHostname ?? "", event.requestPath ?? "");
    if (!site) continue;
    const metric = isNewsletterSignup(event)
      ? "newsletter_signups"
      : isWorksheetDownload(event)
        ? "worksheet_downloads"
        : isInquiry(event)
          ? "inquiry"
          : null;
    if (!metric) continue;
    const key = id(day, site, metric);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const rows: TrafficRow[] = [];
  for (const [key, value] of counts) {
    const [day, site, metric] = key.split("|");
    rows.push({
      day,
      site: site as SiteId,
      metric: metric as TrafficRow["metric"],
      dimension: "total",
      key: TOTAL_KEY,
      value,
    });
  }
  return rows;
}

export async function fetchConversionRows(today: string): Promise<{
  rows: TrafficRow[];
  warning?: string;
}> {
  const token = logsToken();
  if (!token) {
    return {
      rows: [],
      warning: "Newsletter and worksheet counts need a Vercel token that can read request logs.",
    };
  }
  const days = recentDays(today, CONVERSION_DAYS);
  const start = easternDayBounds(days[0]).start.toISOString();
  const end = easternDayBounds(days[days.length - 1]).end.toISOString();
  try {
    const [signups, downloads, inquiries] = await Promise.all([
      queryRequests(token, start, end, 'requestPath:"/api/newsletter" AND requestMethod:POST AND httpStatus:200'),
      queryRequests(token, start, end, "requestPath:*pdf* AND requestMethod:GET AND httpStatus:200"),
      queryRequests(token, start, end, 'requestPath:"/api/contact" AND requestMethod:POST AND httpStatus:200'),
    ]);
    return { rows: conversionRows([...signups, ...downloads, ...inquiries], today) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      rows: [],
      warning: `Newsletter and worksheet counts were not updated. ${message}`,
    };
  }
}

async function queryRequests(
  token: string,
  start: string,
  end: string,
  filter: string
): Promise<RequestEvent[]> {
  const events: RequestEvent[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const body: Record<string, unknown> = {
      scope: { ownerId: VERCEL_ANALYTICS_TEAM_ID, projectIds: [ADVISORS_PROJECT] },
      event: "vercel.proxy_response",
      timeRange: { start, end },
      select: ["requestPath", "requestHostname", "requestMethod", "httpStatus"],
      filter,
      limit: 1000,
    };
    if (cursor) body.cursor = cursor;
    const response = await fetch(
      `https://api.vercel.com/v1/observability/events?teamId=${VERCEL_ANALYTICS_TEAM_ID}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.timeout(30_000),
      }
    );
    const payload = (await response.json().catch(() => null)) as {
      error?: { message?: string };
      events?: RequestEvent[];
      pagination?: { hasMore?: boolean; nextCursor?: string | null };
    } | null;
    if (!response.ok) {
      const message = payload?.error?.message || `Vercel request logs returned ${response.status}.`;
      throw new Error(message);
    }
    events.push(...(payload?.events ?? []));
    const next = payload?.pagination?.nextCursor;
    if (!payload?.pagination?.hasMore || !next) break;
    cursor = next;
  }
  return events;
}

function pathOnly(path: string): string {
  const cut = path.split("?")[0] || "/";
  return cut.length > 1 && cut.endsWith("/") ? cut.slice(0, -1) : cut;
}

function id(day: string, site: string, metric: string): string {
  return `${day}|${site}|${metric}`;
}
