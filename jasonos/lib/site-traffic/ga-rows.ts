import { DIRECT_KEY, PAIR_SEP, TOTAL_KEY, type TrafficDimension, type TrafficRow } from "@/lib/site-traffic/rows";
import type { SiteId } from "@/lib/site-traffic/sites";

export const GA_RECONNECT =
  "Reconnect Advisors Google in Settings and allow Google Analytics. The current sign-in can read mail and calendar, not the site properties.";

export type AnalyticsAccess = {
  ok: boolean;
  permission: boolean;
  message: string;
  links: { label: string; href: string }[];
};

/** Turn a Google Analytics refusal into a sentence that says what to do. */
export function analyticsErrorText(status: number, body: string): string {
  const message = googleMessage(body);
  if (/insufficient|ACCESS_TOKEN_SCOPE/i.test(body) || /insufficient/i.test(message)) {
    return GA_RECONNECT;
  }
  if (/analyticsadmin\.googleapis\.com|Analytics Admin API/i.test(message)) {
    return "Google Analytics Admin API is turned off for the JasonOS Google project. Turn it on, wait a few minutes, then run Sync now.";
  }
  if (/analyticsdata\.googleapis\.com|Analytics Data API/i.test(message)) {
    return "Google Analytics Data API is turned off for the JasonOS Google project. Turn it on, wait a few minutes, then run Sync now.";
  }
  const detail = message.replace(/\s+/g, " ").trim();
  return detail
    ? `Google Analytics refused the Advisors Google sign-in (${status}). ${detail.slice(0, 220)}`
    : `Google Analytics refused the Advisors Google sign-in (${status}).`;
}

export function analyticsEnableLinks(body: string): { label: string; href: string }[] {
  const project = body.match(/project(?:=| )(\d+)/)?.[1];
  if (!project) return [];
  if (!/analyticsadmin|analyticsdata|Admin API|Data API/i.test(body)) return [];
  return [
    {
      label: "Turn on the Analytics Admin API",
      href: `https://console.developers.google.com/apis/api/analyticsadmin.googleapis.com/overview?project=${project}`,
    },
    {
      label: "Turn on the Analytics Data API",
      href: `https://console.developers.google.com/apis/api/analyticsdata.googleapis.com/overview?project=${project}`,
    },
  ];
}

function googleMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } };
    if (parsed.error?.message) return parsed.error.message;
  } catch {
    // Google sometimes returns plain text.
  }
  return body;
}

export type GaReport = {
  dimensionHeaders?: Array<{ name?: string }>;
  metricHeaders?: Array<{ name?: string }>;
  rows?: Array<{
    dimensionValues?: Array<{ value?: string }>;
    metricValues?: Array<{ value?: string }>;
  }>;
};

export function gaDay(value: string | undefined): string | null {
  const text = (value ?? "").trim();
  if (/^\d{8}$/.test(text)) return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  return null;
}

export function measurementIdOf(stream: unknown): string | null {
  const row = record(stream);
  const web = record(row?.webStreamData);
  const id = text(web?.measurementId) || text(row?.measurementId);
  return id && /^G-[A-Z0-9]+$/i.test(id) ? id.toUpperCase() : null;
}

export function propertyIdOf(name: string | undefined): string | null {
  const match = /^properties\/(\d+)$/.exec((name ?? "").trim());
  return match?.[1] ?? null;
}

export function totalRows(site: SiteId, report: GaReport, days: string[]): TrafficRow[] {
  const byDay = new Map<string, { users: number; views: number }>();
  for (const day of days) byDay.set(day, { users: 0, views: 0 });
  for (const row of report.rows ?? []) {
    const day = gaDay(dimension(report, row, "date"));
    if (!day || !byDay.has(day)) continue;
    byDay.set(day, {
      users: metric(report, row, "totalUsers"),
      views: metric(report, row, "screenPageViews"),
    });
  }
  const rows: TrafficRow[] = [];
  for (const [day, counts] of byDay) {
    rows.push(total(site, day, "visitors", counts.users));
    rows.push(total(site, day, "pageviews", counts.views));
  }
  return rows;
}

export function breakdownRows(
  site: SiteId,
  report: GaReport,
  days: string[],
  dimensionName: string,
  dimensionKey: TrafficDimension,
  blank: "direct" | "root" | "skip"
): TrafficRow[] {
  const rows: TrafficRow[] = [];
  for (const row of report.rows ?? []) {
    const day = gaDay(dimension(report, row, "date"));
    if (!day || !days.includes(day)) continue;
    const key = breakdownKey(dimension(report, row, dimensionName), blank);
    if (!key) continue;
    const users = metric(report, row, "totalUsers");
    const views = metric(report, row, "screenPageViews");
    rows.push({ day, site, metric: "visitors", dimension: dimensionKey, key, value: users });
    rows.push({ day, site, metric: "pageviews", dimension: dimensionKey, key, value: views });
  }
  return collapse(rows);
}

export function pairRows(
  site: SiteId,
  report: GaReport,
  days: string[],
  otherDimension: "sessionMedium" | "sessionCampaignName",
  dimensionKey: "utm_medium" | "utm_campaign"
): TrafficRow[] {
  const rows: TrafficRow[] = [];
  for (const row of report.rows ?? []) {
    const day = gaDay(dimension(report, row, "date"));
    if (!day || !days.includes(day)) continue;
    const source = clean(dimension(report, row, "sessionSource"));
    const other = clean(dimension(report, row, otherDimension));
    if (!source || !other) continue;
    const key = `${source}${PAIR_SEP}${other}`.slice(0, 300);
    rows.push({
      day,
      site,
      metric: "visitors",
      dimension: dimensionKey,
      key,
      value: metric(report, row, "totalUsers"),
    });
    rows.push({
      day,
      site,
      metric: "pageviews",
      dimension: dimensionKey,
      key,
      value: metric(report, row, "screenPageViews"),
    });
  }
  return collapse(rows);
}

export function eventRows(
  site: SiteId,
  report: GaReport,
  days: string[],
  metricName: "cta_click" | "newsletter_signup_success" | "worksheet_download",
  dimensionKey: TrafficDimension | "total",
  paramDimension: string | null
): TrafficRow[] {
  const rows: TrafficRow[] = [];
  for (const row of report.rows ?? []) {
    const day = gaDay(dimension(report, row, "date"));
    if (!day || !days.includes(day)) continue;
    if (dimension(report, row, "eventName") !== metricName) continue;
    const key = paramDimension ? clean(dimension(report, row, paramDimension)) : TOTAL_KEY;
    if (!key) continue;
    rows.push({
      day,
      site,
      metric: metricName,
      dimension: dimensionKey,
      key: key.slice(0, 300),
      value: metric(report, row, "eventCount"),
    });
  }
  return collapse(rows);
}

export function referrerKey(value: string | undefined): string {
  const raw = clean(value);
  if (!raw) return DIRECT_KEY;
  try {
    const host = new URL(raw.includes("://") ? raw : `https://${raw}`).hostname.replace(/^www\./, "");
    return host || DIRECT_KEY;
  } catch {
    return raw.slice(0, 300);
  }
}

function breakdownKey(value: string | undefined, blank: "direct" | "root" | "skip"): string | null {
  if (blank === "direct") return referrerKey(value);
  const textValue = clean(value);
  if (textValue) {
    if (blank === "root") return pageKey(textValue);
    return textValue.slice(0, 300);
  }
  if (blank === "root") return "/";
  return null;
}

export function pageKey(value: string): string {
  const path = value.split("?")[0] || "/";
  if (path === "/") return "/";
  return (path.endsWith("/") ? path.slice(0, -1) : path).slice(0, 300);
}

function total(site: SiteId, day: string, metricName: "visitors" | "pageviews", value: number): TrafficRow {
  return { day, site, metric: metricName, dimension: "total", key: TOTAL_KEY, value };
}

function dimension(report: GaReport, row: NonNullable<GaReport["rows"]>[number], name: string): string {
  const index = (report.dimensionHeaders ?? []).findIndex((header) => header.name === name);
  if (index < 0) return "";
  return row.dimensionValues?.[index]?.value ?? "";
}

function metric(report: GaReport, row: NonNullable<GaReport["rows"]>[number], name: string): number {
  const index = (report.metricHeaders ?? []).findIndex((header) => header.name === name);
  if (index < 0) return 0;
  const raw = Number(row.metricValues?.[index]?.value ?? 0);
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.round(raw));
}

function clean(value: string | undefined): string {
  const textValue = (value ?? "").trim();
  if (!textValue || textValue === "(not set)" || textValue === "(none)" || textValue === "null") return "";
  return textValue;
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

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
