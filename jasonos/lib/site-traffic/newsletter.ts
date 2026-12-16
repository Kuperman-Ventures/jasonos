import { etYmd } from "@/lib/dates";
import { recentDays } from "@/lib/site-traffic/rows";

export const BEEHIIV_PUBLICATION_ID = "pub_0205f3aa-a5f4-4a1b-8eee-01e77cf16afc";
export const NEWSLETTER_DAYS = 14;

const ORIGIN = "https://api.beehiiv.com/v2";

export type NewsletterDayRow = {
  day: string;
  subscribersTotal: number | null;
  subscribersNew: number;
  subscribersUnsubscribed: number | null;
};

export type NewsletterIssueRow = {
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

type Subscription = { status?: string; created?: number };
type Post = {
  id?: string;
  title?: string;
  status?: string;
  publish_date?: number;
  stats?: {
    email?: {
      recipients?: number;
      opens?: number;
      unique_opens?: number;
      clicks?: number;
      unique_clicks?: number;
    };
    web?: { views?: number };
  };
};

const SIGNUP_STATUSES = new Set([
  "active",
  "inactive",
  "pending",
  "validating",
  "paused",
  "needs_attention",
]);

/**
 * subscribers_new is subscriptions created that day.
 * subscribers_total is the current active count, and only for today.
 * beehiiv has no unsubscribe date, so a past day's list size cannot be rebuilt.
 * Past days leave subscribers_total empty here so the sync can keep what it already stored.
 * subscribers_unsubscribed stays empty for the same reason.
 */
export function newsletterDays(
  subscriptions: Subscription[],
  activeTotal: number | null,
  today: string
): NewsletterDayRow[] {
  const days = recentDays(today, NEWSLETTER_DAYS);
  const created = new Map<string, number>();
  for (const day of days) created.set(day, 0);
  for (const subscription of subscriptions) {
    if (!subscription.created || !SIGNUP_STATUSES.has(subscription.status ?? "")) continue;
    const day = etYmd(subscription.created * 1000);
    if (!created.has(day)) continue;
    created.set(day, (created.get(day) ?? 0) + 1);
  }
  return days.map((day) => ({
    day,
    subscribersTotal: day === today ? activeTotal : null,
    subscribersNew: created.get(day) ?? 0,
    subscribersUnsubscribed: null,
  }));
}

/** Keep a list size already stored for a day when this sync does not have a new one. */
export function keepRecordedTotals(
  rows: NewsletterDayRow[],
  recorded: Array<{ day: string; subscribersTotal: number | null }>
): NewsletterDayRow[] {
  const byDay = new Map(recorded.map((row) => [row.day.slice(0, 10), row.subscribersTotal]));
  return rows.map((row) => ({
    ...row,
    subscribersTotal: row.subscribersTotal ?? byDay.get(row.day) ?? null,
  }));
}

export function issueFromPost(post: Post, now = Date.now()): NewsletterIssueRow | null {
  if (!post.id || !post.title) return null;
  if (post.status !== "confirmed" && post.status !== "archived") return null;
  if (!post.publish_date) return null;
  const sentMs = post.publish_date * 1000;
  if (sentMs > now) return null;
  const email = post.stats?.email;
  const sentAt = new Date(sentMs).toISOString();
  return {
    postId: post.id,
    title: post.title,
    sentAt,
    recipients: count(email?.recipients),
    opens: count(email?.opens),
    uniqueOpens: count(email?.unique_opens),
    clicks: count(email?.clicks),
    uniqueClicks: count(email?.unique_clicks),
    webViews: count(post.stats?.web?.views),
    utmCampaign: etYmd(sentMs),
  };
}

export async function fetchNewsletter(
  today: string,
  apiKey?: string | null
): Promise<{
  days: NewsletterDayRow[];
  issues: NewsletterIssueRow[];
  error?: string;
  note?: string;
}> {
  const key = apiKey?.trim();
  if (!key) {
    return {
      days: [],
      issues: [],
      error: "Paste a beehiiv API key in Settings.",
    };
  }
  try {
    const [activeTotal, subscriptions, issues] = await Promise.all([
      activeCount(key),
      subscriptionsCreatedInWindow(key, today),
      publishedIssues(key),
    ]);
    return {
      days: newsletterDays(subscriptions, activeTotal, today),
      issues,
      note: "Beehiiv does not return the day someone unsubscribed, so that column is empty.",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { days: [], issues: [], error: message };
  }
}

async function activeCount(key: string): Promise<number | null> {
  const payload = await beehiivGet(key, "/subscriptions", {
    status: "active",
    limit: "1",
    page: "1",
  });
  const total = record(payload)?.total_results;
  return typeof total === "number" && total >= 0 ? total : null;
}

async function subscriptionsCreatedInWindow(key: string, today: string): Promise<Subscription[]> {
  const days = recentDays(today, NEWSLETTER_DAYS);
  const pages = await Promise.all(
    days.map((day) =>
      beehiivGet(key, "/subscriptions", {
        creation_date: day.replaceAll("-", "/"),
        status: "all",
        limit: "100",
        page: "1",
      })
    )
  );
  return pages.flatMap((payload) => {
    const data = record(payload)?.data;
    return Array.isArray(data) ? (data as Subscription[]) : [];
  });
}

async function publishedIssues(key: string): Promise<NewsletterIssueRow[]> {
  const issues: NewsletterIssueRow[] = [];
  for (const status of ["confirmed", "archived"]) {
    for (let page = 1; page <= 20; page += 1) {
      const payload = await beehiivGet(key, "/posts", {
        status,
        "expand[]": "stats",
        limit: "50",
        page: String(page),
        order_by: "publish_date",
        direction: "desc",
      });
      const data = record(payload)?.data;
      const posts = Array.isArray(data) ? (data as Post[]) : [];
      for (const post of posts) {
        const issue = issueFromPost(post);
        if (issue) issues.push(issue);
      }
      const totalPages = record(payload)?.total_pages;
      if (!posts.length || (typeof totalPages === "number" && page >= totalPages)) break;
    }
  }
  return issues;
}

async function beehiivGet(
  key: string,
  path: string,
  query: Record<string, string>
): Promise<unknown> {
  const params = new URLSearchParams(query);
  const url = `${ORIGIN}/publications/${BEEHIIV_PUBLICATION_ID}${path}?${params.toString()}`;
  let response = await request(key, url);
  if (response.status === 202) {
    const wait = Math.min(Number(response.headers.get("retry-after")) || 2, 5);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    response = await request(key, url);
  }
  const body = await response.text();
  if (!response.ok) {
    const cleaned = body.split(key).join("[key]").replace(/\s+/g, " ").trim();
    throw new Error(`beehiiv returned ${response.status}.${cleaned ? ` ${cleaned.slice(0, 240)}` : ""}`);
  }
  return body ? (JSON.parse(body) as unknown) : {};
}

function request(key: string, url: string): Promise<Response> {
  return fetch(url, {
    headers: { Authorization: `Bearer ${key}` },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
}

function count(value: unknown): number {
  const n = typeof value === "number" ? value : 0;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
