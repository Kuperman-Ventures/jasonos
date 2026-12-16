import "server-only";

import { addDaysYmd, etToday } from "@/lib/dates";
import { keepRecordedTotals } from "@/lib/site-traffic/newsletter";
import { buildTrafficView, type TrafficView } from "@/lib/site-traffic/aggregate";
import {
  DIMENSIONS,
  METRICS,
  type TrafficDimension,
  type TrafficMetric,
  type TrafficRow,
} from "@/lib/site-traffic/rows";
import { isSiteId, type SiteId } from "@/lib/site-traffic/sites";
import { createServiceRoleClient } from "@/lib/supabase/server";

const PAGE = 1000;

export async function getSiteTrafficView(input: {
  site?: string;
  days?: number;
  today?: string;
} = {}): Promise<TrafficView> {
  const today = input.today ?? etToday();
  const days = input.days ?? 30;
  const site = input.site && isSiteId(input.site) ? input.site : undefined;
  const headline = Math.min(7, Math.max(1, days));
  const span = Math.max(days, headline * 2);
  const since = addDaysYmd(today, -(Math.min(90, Math.max(1, span)) - 1));
  const totalCount = await countTrafficRows();
  const rows = totalCount === 0 ? [] : await loadTrafficRows(since);
  return buildTrafficView(rows, { today, days, site, empty: totalCount === 0 });
}

export async function upsertTrafficRows(rows: TrafficRow[]): Promise<number> {
  if (!rows.length) return 0;
  const sb = createServiceRoleClient();
  const fetchedAt = new Date().toISOString();
  let written = 0;
  for (let i = 0; i < rows.length; i += 400) {
    const chunk = rows.slice(i, i + 400).map((row) => ({
      day: row.day,
      site: row.site,
      metric: row.metric,
      dimension: row.dimension,
      key: row.key,
      value: row.value,
      fetched_at: fetchedAt,
    }));
    const { error } = await sb
      .from("site_traffic_daily")
      .upsert(chunk, { onConflict: "day,site,metric,dimension,key" });
    if (error) throw new Error(error.message);
    written += chunk.length;
  }
  return written;
}

async function countTrafficRows(): Promise<number> {
  const sb = createServiceRoleClient();
  const { count, error } = await sb
    .from("site_traffic_daily")
    .select("id", { count: "exact", head: true });
  if (error) throw new Error(error.message);
  return count ?? 0;
}

async function loadTrafficRows(since: string): Promise<TrafficRow[]> {
  const sb = createServiceRoleClient();
  const rows: TrafficRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from("site_traffic_daily")
      .select("day, site, metric, dimension, key, value")
      .gte("day", since)
      .order("day", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    for (const row of page) {
      const site = String(row.site);
      const dimension = asDimension(row.dimension);
      const metric = asMetric(row.metric);
      if (!isSiteId(site) || !dimension || !metric) continue;
      rows.push({
        day: String(row.day).slice(0, 10),
        site,
        metric,
        dimension,
        key: String(row.key ?? ""),
        value: Number(row.value) || 0,
      });
    }
    if (page.length < PAGE) break;
  }
  return rows;
}

function asDimension(value: unknown): TrafficDimension | null {
  return DIMENSIONS.find((dimension) => dimension === value) ?? null;
}

function asMetric(value: unknown): TrafficMetric | null {
  return METRICS.find((metric) => metric === value) ?? null;
}

export type { SiteId };

export type NewsletterDayRecord = {
  day: string;
  subscribersTotal: number | null;
  subscribersNew: number;
  subscribersUnsubscribed: number | null;
};

export type NewsletterIssueRecord = {
  postId: string;
  title: string;
  sentAt: string | null;
  recipients: number;
  opens: number;
  uniqueOpens: number;
  clicks: number;
  uniqueClicks: number;
  webViews: number;
  utmCampaign: string;
};

export type VisitorCompanyRecord = {
  day: string;
  companyName: string;
  domain: string;
  industry: string | null;
  employeeCount: string | null;
  pagesViewed: number | null;
  firstSeen: string | null;
  lastSeen: string | null;
  apolloAccountId: string | null;
};

export async function upsertVisitorCompanies(rows: VisitorCompanyRecord[]): Promise<number> {
  if (!rows.length) return 0;
  const sb = createServiceRoleClient();
  const fetchedAt = new Date().toISOString();
  let written = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200).map((row) => ({
      day: row.day,
      company_name: row.companyName,
      domain: row.domain,
      industry: row.industry,
      employee_count: row.employeeCount,
      pages_viewed: row.pagesViewed,
      first_seen: row.firstSeen,
      last_seen: row.lastSeen,
      apollo_account_id: row.apolloAccountId,
      fetched_at: fetchedAt,
    }));
    const { error } = await sb
      .from("site_visitor_companies")
      .upsert(chunk, { onConflict: "day,domain" });
    if (error) throw new Error(error.message);
    written += chunk.length;
  }
  return written;
}

export async function upsertNewsletterDays(rows: NewsletterDayRecord[]): Promise<number> {
  if (!rows.length) return 0;
  const sb = createServiceRoleClient();
  const fetchedAt = new Date().toISOString();
  const { data, error: readError } = await sb
    .from("newsletter_daily")
    .select("day, subscribers_total")
    .in(
      "day",
      rows.map((row) => row.day)
    );
  if (readError) throw new Error(readError.message);
  const kept = keepRecordedTotals(
    rows,
    (data ?? []).map((row) => ({
      day: String(row.day).slice(0, 10),
      subscribersTotal: row.subscribers_total == null ? null : Number(row.subscribers_total),
    }))
  );
  const { error } = await sb.from("newsletter_daily").upsert(
    kept.map((row) => ({
      day: row.day,
      subscribers_total: row.subscribersTotal,
      subscribers_new: row.subscribersNew,
      subscribers_unsubscribed: row.subscribersUnsubscribed,
      fetched_at: fetchedAt,
    })),
    { onConflict: "day" }
  );
  if (error) throw new Error(error.message);
  return rows.length;
}

export async function upsertNewsletterIssues(
  rows: NewsletterIssueRecord[]
): Promise<number> {
  if (!rows.length) return 0;
  const sb = createServiceRoleClient();
  const fetchedAt = new Date().toISOString();
  let written = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200).map((row) => ({
      post_id: row.postId,
      title: row.title,
      sent_at: row.sentAt,
      recipients: row.recipients,
      opens: row.opens,
      unique_opens: row.uniqueOpens,
      clicks: row.clicks,
      unique_clicks: row.uniqueClicks,
      web_views: row.webViews,
      utm_campaign: row.utmCampaign,
      fetched_at: fetchedAt,
    }));
    const { error } = await sb.from("newsletter_issues").upsert(chunk, { onConflict: "post_id" });
    if (error) throw new Error(error.message);
    written += chunk.length;
  }
  return written;
}

export async function loadOutcomeTables(since: string): Promise<{
  newsletter: NewsletterDayRecord[];
  issues: NewsletterIssueRecord[];
  visitorCompanies: VisitorCompanyRecord[];
}> {
  const sb = createServiceRoleClient();
  const [days, issues, companies] = await Promise.all([
    sb
      .from("newsletter_daily")
      .select("day, subscribers_total, subscribers_new, subscribers_unsubscribed")
      .gte("day", since)
      .order("day", { ascending: true }),
    sb
      .from("newsletter_issues")
      .select(
        "post_id, title, sent_at, recipients, opens, unique_opens, clicks, unique_clicks, web_views, utm_campaign"
      )
      .order("sent_at", { ascending: false })
      .limit(100),
    sb
      .from("site_visitor_companies")
      .select(
        "day, company_name, domain, industry, employee_count, pages_viewed, first_seen, last_seen, apollo_account_id"
      )
      .gte("day", since)
      .order("day", { ascending: false })
      .limit(200),
  ]);
  if (days.error) throw new Error(days.error.message);
  if (issues.error) throw new Error(issues.error.message);
  if (companies.error) throw new Error(companies.error.message);
  return {
    newsletter: (days.data ?? []).map((row) => ({
      day: String(row.day).slice(0, 10),
      subscribersTotal: row.subscribers_total == null ? null : Number(row.subscribers_total),
      subscribersNew: Number(row.subscribers_new) || 0,
      subscribersUnsubscribed:
        row.subscribers_unsubscribed == null ? null : Number(row.subscribers_unsubscribed),
    })),
    issues: (issues.data ?? []).map((row) => ({
      postId: String(row.post_id),
      title: String(row.title ?? ""),
      sentAt: row.sent_at ? String(row.sent_at) : null,
      recipients: Number(row.recipients) || 0,
      opens: Number(row.opens) || 0,
      uniqueOpens: Number(row.unique_opens) || 0,
      clicks: Number(row.clicks) || 0,
      uniqueClicks: Number(row.unique_clicks) || 0,
      webViews: Number(row.web_views) || 0,
      utmCampaign: String(row.utm_campaign ?? ""),
    })),
    visitorCompanies: (companies.data ?? []).map((row) => ({
      day: String(row.day).slice(0, 10),
      companyName: String(row.company_name ?? ""),
      domain: String(row.domain ?? ""),
      industry: row.industry ? String(row.industry) : null,
      employeeCount: row.employee_count ? String(row.employee_count) : null,
      pagesViewed: row.pages_viewed == null ? null : Number(row.pages_viewed),
      firstSeen: row.first_seen ? String(row.first_seen) : null,
      lastSeen: row.last_seen ? String(row.last_seen) : null,
      apolloAccountId: row.apollo_account_id ? String(row.apollo_account_id) : null,
    })),
  };
}

export async function markGrantInUse(id: string, today: string): Promise<void> {
  const sb = createServiceRoleClient();
  const { error } = await sb
    .from("connection_grants")
    .update({ status: "in_use", verified_on: today, updated_by: "jasonos" })
    .eq("id", id)
    .eq("status", "unverified");
  if (error) throw new Error(error.message);
}
