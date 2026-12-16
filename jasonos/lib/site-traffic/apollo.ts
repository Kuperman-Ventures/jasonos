import { addDaysYmd } from "@/lib/dates";

const VISITORS_URL = "https://api.apollo.io/api/v1/website_visitors/domain_aggregates";

export type VisitorCompanyRow = {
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

/**
 * Apollo documents one website-visitor call. It requires the Apollo id of a
 * company you already know. It does not return the list of companies that
 * visited the site. This asks for that list anyway and returns Apollo's answer.
 */
export async function fetchVisitorCompanies(
  today: string,
  apiKey: string | null
): Promise<{ rows: VisitorCompanyRow[]; error?: string }> {
  const key = apiKey?.trim();
  if (!key) {
    return { rows: [], error: "Paste an Apollo API key in Settings." };
  }
  const from = addDaysYmd(today, -6).replaceAll("-", "");
  const to = today.replaceAll("-", "");
  const params = new URLSearchParams({
    domain: "kupermanadvisors.com",
    from,
    to,
  });
  try {
    const response = await fetch(`${VISITORS_URL}?${params.toString()}`, {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-cache",
        "x-api-key": key,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.text();
    const cleaned = body.split(key).join("[key]").replace(/\s+/g, " ").trim();
    if (!response.ok) {
      return {
        rows: [],
        error: `Apollo website visitors returned ${response.status}.${cleaned ? ` ${cleaned.slice(0, 240)}` : ""}`,
      };
    }
    return { rows: companiesFromPayload(body, today) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { rows: [], error: message.split(key).join("[key]") };
  }
}

function companiesFromPayload(body: string, today: string): VisitorCompanyRow[] {
  if (!body) return [];
  let payload: unknown;
  try {
    payload = JSON.parse(body) as unknown;
  } catch {
    return [];
  }
  const root = record(payload);
  const rows: VisitorCompanyRow[] = [];
  const buckets = [
    root?.organizations,
    root?.accounts,
    root?.companies,
    root?.website_visitors,
  ];
  for (const bucket of buckets) {
    if (!Array.isArray(bucket)) continue;
    for (const item of bucket) {
      const row = companyRow(item, today);
      if (row) rows.push(row);
    }
  }
  const single = companyRow(root?.organization ?? root?.account, today);
  if (single) rows.push(single);
  return rows;
}

function companyRow(value: unknown, today: string): VisitorCompanyRow | null {
  const row = record(value);
  if (!row) return null;
  const domain = text(row.domain) || text(row.primary_domain);
  if (!domain) return null;
  return {
    day: today,
    companyName: text(row.name) || text(row.company_name) || domain,
    domain,
    industry: text(row.industry),
    employeeCount: text(row.employee_count) || text(row.estimated_num_employees),
    pagesViewed: numberOrNull(row.pages_viewed ?? row.page_views),
    firstSeen: text(row.first_visited_at) || text(row.first_seen),
    lastSeen: text(row.last_visited_at) || text(row.last_seen),
    apolloAccountId: text(row.id) || text(row.organization_id) || text(row.account_id),
  };
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function numberOrNull(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}
