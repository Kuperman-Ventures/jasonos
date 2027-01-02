import { addDaysYmd } from "@/lib/dates";

export const WATCH_LABEL = "Website watch";
export const SEQUENCE_LABEL = "Active sequence";
export const TRACKED_DOMAIN = "kupermanadvisors.com";
export const VISITOR_DELAY_MS = 350;

const ACCOUNTS_SEARCH = "https://api.apollo.io/api/v1/accounts/search";
const CONTACTS_SEARCH = "https://api.apollo.io/api/v1/contacts/search";
const SEQUENCES_SEARCH = "https://api.apollo.io/api/v1/emailer_campaigns/search";
const LABELS_URL = "https://api.apollo.io/api/v1/labels";
const VISITORS_URL = "https://api.apollo.io/api/v1/website_visitors/domain_aggregates";

export type WatchAccount = {
  apolloAccountId: string;
  organizationId: string | null;
  name: string;
  domain: string | null;
  industry: string | null;
  employeeCount: string | null;
  labels: string[];
};

export type TopPath = { path: string; visits: number };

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
  topPaths: TopPath[];
};

export type VisitorVerdict =
  | { kind: "miss" }
  | { kind: "hit"; row: VisitorCompanyRow }
  | { kind: "stop"; message: string }
  | { kind: "error"; message: string };

type ApolloPage = { rows: unknown[]; page: number; totalPages: number };

export function mergeWatchAccounts(accounts: WatchAccount[]): WatchAccount[] {
  const byId = new Map<string, WatchAccount>();
  for (const account of accounts) {
    const id = account.apolloAccountId.trim();
    if (!id) continue;
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, { ...account, apolloAccountId: id, labels: uniqueLabels(account.labels) });
      continue;
    }
    byId.set(id, {
      apolloAccountId: id,
      organizationId: existing.organizationId || account.organizationId,
      name: preferName(existing.name, account.name, id),
      domain: existing.domain || account.domain,
      industry: existing.industry || account.industry,
      employeeCount: existing.employeeCount || account.employeeCount,
      labels: uniqueLabels([...existing.labels, ...account.labels]),
    });
  }
  return [...byId.values()];
}

export function accountFromApi(value: unknown, labels: string[]): WatchAccount | null {
  const row = record(value);
  if (!row) return null;
  const organization = record(row.organization);
  const id = text(row.id) || text(row.account_id);
  if (!id) return null;
  return {
    apolloAccountId: id,
    organizationId: text(row.organization_id) || text(organization?.id),
    name: text(row.name) || text(row.organization_name) || id,
    domain: cleanDomain(text(row.domain) || text(row.primary_domain)),
    industry: industryText(row.industry),
    employeeCount: employeeText(row.estimated_num_employees ?? row.employee_count),
    labels: uniqueLabels(labels),
  };
}

export function accountFromContact(value: unknown): WatchAccount | null {
  const row = record(value);
  if (!row) return null;
  const account = record(row.account);
  const organization = record(row.organization) ?? record(account?.organization);
  const id = text(account?.id) || text(row.account_id);
  if (!id) return null;
  return {
    apolloAccountId: id,
    organizationId:
      text(account?.organization_id) || text(row.organization_id) || text(organization?.id),
    name: text(account?.name) || text(row.organization_name) || text(row.account_name) || id,
    domain: cleanDomain(
      text(account?.domain) || text(account?.primary_domain) || text(row.domain)
    ),
    industry: industryText(account?.industry ?? row.industry),
    employeeCount: employeeText(
      account?.estimated_num_employees ?? account?.employee_count ?? row.estimated_num_employees
    ),
    labels: [SEQUENCE_LABEL],
  };
}

export function interpretVisitorResponse(
  status: number,
  body: string,
  account: WatchAccount,
  today: string
): VisitorVerdict {
  const cleaned = body.replace(/\s+/g, " ").trim();
  if (status === 429) return { kind: "stop", message: "Apollo rate limit" };
  if (status === 401 || status === 403) {
    return { kind: "stop", message: `Apollo rejected the key (${status}).` };
  }
  if (status === 404 && /stats not found/i.test(cleaned)) return { kind: "miss" };
  if (status !== 200) {
    return {
      kind: "error",
      message: `Apollo website visitors returned ${status}.${cleaned ? ` ${cleaned.slice(0, 180)}` : ""}`,
    };
  }
  const hit = hitFromPayload(body, account, today);
  return hit ? { kind: "hit", row: hit } : { kind: "miss" };
}

export async function collectWatchAccounts(
  apiKey: string
): Promise<{ accounts: WatchAccount[]; error?: string }> {
  try {
    const labelId = await ensureWatchLabel(apiKey);
    const labeled = await searchLabeledAccounts(apiKey, labelId);
    const sequenced = await searchSequenceAccounts(apiKey);
    return { accounts: mergeWatchAccounts([...labeled, ...sequenced]) };
  } catch (error) {
    return { accounts: [], error: error instanceof Error ? error.message : String(error) };
  }
}

export async function readVisitorVerdict(
  apiKey: string,
  account: WatchAccount,
  today: string
): Promise<VisitorVerdict> {
  if (!account.organizationId) return { kind: "miss" };
  const from = addDaysYmd(today, -7).replaceAll("-", "");
  const to = today.replaceAll("-", "");
  const params = new URLSearchParams({
    organization_id: account.organizationId,
    domain: TRACKED_DOMAIN,
    from,
    to,
  });
  try {
    const response = await fetch(`${VISITORS_URL}?${params.toString()}`, {
      headers: apolloHeaders(apiKey),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.text();
    return interpretVisitorResponse(response.status, stripKey(body, apiKey), account, today);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { kind: "error", message: stripKey(message, apiKey) };
  }
}

async function ensureWatchLabel(apiKey: string): Promise<string> {
  const existing = await findWatchLabel(apiKey);
  if (existing) return existing;
  const created = await apolloJson(apiKey, LABELS_URL, {
    method: "POST",
    body: JSON.stringify({ name: WATCH_LABEL, modality: "accounts" }),
  });
  if (created.status === 422) {
    const again = await findWatchLabel(apiKey);
    if (again) return again;
  }
  if (created.status < 200 || created.status >= 300) {
    throw new Error(`Apollo labels returned ${created.status}. ${created.body.slice(0, 180)}`);
  }
  const id = labelIdFromPayload(created.body, WATCH_LABEL);
  if (!id) throw new Error("Apollo created the Website watch list without an id.");
  return id;
}

async function findWatchLabel(apiKey: string): Promise<string | null> {
  const listed = await apolloJson(apiKey, LABELS_URL, { method: "GET" });
  if (listed.status < 200 || listed.status >= 300) {
    throw new Error(`Apollo labels returned ${listed.status}. ${listed.body.slice(0, 180)}`);
  }
  return labelIdFromPayload(listed.body, WATCH_LABEL);
}

async function searchLabeledAccounts(apiKey: string, labelId: string): Promise<WatchAccount[]> {
  const pages = await eachPage(apiKey, ACCOUNTS_SEARCH, { account_label_ids: [labelId] }, "accounts");
  return pages.flatMap((row) => {
    const account = accountFromApi(row, [WATCH_LABEL]);
    return account ? [account] : [];
  });
}

async function searchSequenceAccounts(apiKey: string): Promise<WatchAccount[]> {
  const sequences = await eachPage(apiKey, SEQUENCES_SEARCH, {}, "emailer_campaigns");
  const activeIds = sequences.flatMap((row) => {
    const recordRow = record(row);
    if (!recordRow || recordRow.active !== true || recordRow.archived === true) return [];
    const id = text(recordRow.id);
    return id ? [id] : [];
  });
  if (!activeIds.length) return [];
  const contacts: unknown[] = [];
  for (let i = 0; i < activeIds.length; i += 20) {
    const chunk = activeIds.slice(i, i + 20);
    contacts.push(
      ...(await eachPage(apiKey, CONTACTS_SEARCH, { emailer_campaign_ids: chunk }, "contacts"))
    );
  }
  return contacts.flatMap((row) => {
    const account = accountFromContact(row);
    return account ? [account] : [];
  });
}

async function eachPage(
  apiKey: string,
  url: string,
  body: Record<string, unknown>,
  listKey: string
): Promise<unknown[]> {
  const rows: unknown[] = [];
  for (let page = 1; page <= 500; page += 1) {
    const response = await apolloJson(apiKey, url, {
      method: "POST",
      body: JSON.stringify({ ...body, page, per_page: 100 }),
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Apollo search returned ${response.status}. ${response.body.slice(0, 180)}`);
    }
    const parsed = parsePage(response.body, listKey);
    rows.push(...parsed.rows);
    if (parsed.rows.length === 0 || page >= parsed.totalPages) break;
  }
  return rows;
}

function parsePage(body: string, listKey: string): ApolloPage {
  const root = record(parseJson(body));
  const rows = root && Array.isArray(root[listKey]) ? root[listKey] : [];
  const pagination = record(root?.pagination);
  const totalPages = Math.max(1, numberOrNull(pagination?.total_pages) ?? 1);
  const page = numberOrNull(pagination?.page) ?? 1;
  return { rows, page, totalPages };
}

function hitFromPayload(body: string, account: WatchAccount, today: string): VisitorCompanyRow | null {
  const root = record(parseJson(body));
  if (!root) return null;
  const signal = record(root.intent_signal_account);
  const buckets = [
    root.domain_aggregates,
    signal?.domain_aggregates,
    record(root.website_visitor_metrics)?.domain_aggregates,
  ];
  let match: Record<string, unknown> | null = null;
  for (const bucket of buckets) {
    if (!Array.isArray(bucket)) continue;
    for (const item of bucket) {
      const row = record(item);
      if (!row) continue;
      if (cleanDomain(text(row.domain)) === TRACKED_DOMAIN) {
        match = row;
        break;
      }
    }
    if (match) break;
  }
  const visits = numberOrNull(match?.total_visits);
  if (!match || visits == null || visits <= 0) return null;
  const domain = account.domain || `account-${account.apolloAccountId}`;
  return {
    day: today,
    companyName: account.name || domain,
    domain,
    industry: account.industry,
    employeeCount: account.employeeCount,
    pagesViewed: visits,
    firstSeen: seenAt(match.first_visit ?? root.first_visited_at ?? signal?.first_visited_at),
    lastSeen: seenAt(match.last_visit ?? root.last_visited_at ?? signal?.last_visited_at),
    apolloAccountId: account.apolloAccountId,
    topPaths: topPaths(match.top_5_paths ?? match.top_paths ?? root.top_paths),
  };
}

function topPaths(value: unknown): TopPath[] {
  if (!Array.isArray(value)) return [];
  const paths: TopPath[] = [];
  for (const item of value) {
    const row = record(item);
    if (!row) continue;
    const raw = text(row._id) || text(row.path) || text(row.url);
    const path = raw ? toPath(raw) : null;
    const visits = numberOrNull(row.total_visits ?? row.visits ?? row.count);
    if (!path) continue;
    paths.push({ path, visits: visits ?? 0 });
  }
  return paths.slice(0, 5);
}

function toPath(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("/")) return trimmed;
  try {
    const url = trimmed.includes("://") ? new URL(trimmed) : new URL(`https://${trimmed}`);
    return url.pathname || "/";
  } catch {
    return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  }
}

function seenAt(value: unknown): string | null {
  if (typeof value === "number" && value >= 19000101 && value <= 29991231) {
    const textValue = String(value);
    return `${textValue.slice(0, 4)}-${textValue.slice(4, 6)}-${textValue.slice(6, 8)}T00:00:00.000Z`;
  }
  const asText = text(value);
  if (!asText) return null;
  if (/^\d{8}$/.test(asText)) {
    return `${asText.slice(0, 4)}-${asText.slice(4, 6)}-${asText.slice(6, 8)}T00:00:00.000Z`;
  }
  const parsed = new Date(asText);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function labelIdFromPayload(body: string, name: string): string | null {
  const root = parseJson(body);
  const wanted = name.trim().toLowerCase();
  const candidates: unknown[] = [];
  if (Array.isArray(root)) candidates.push(...root);
  const recordRoot = record(root);
  if (recordRoot) {
    for (const key of ["labels", "label", "list"]) {
      const value = recordRoot[key];
      if (Array.isArray(value)) candidates.push(...value);
      else if (value) candidates.push(value);
    }
    if (text(recordRoot.name)?.toLowerCase() === wanted) return text(recordRoot.id);
  }
  for (const item of candidates) {
    const row = record(item);
    if (!row) continue;
    if (text(row.name)?.toLowerCase() === wanted && text(row.id)) return text(row.id);
  }
  return null;
}

async function apolloJson(
  apiKey: string,
  url: string,
  init: { method: string; body?: string }
): Promise<{ status: number; body: string }> {
  const response = await fetch(url, {
    method: init.method,
    headers: apolloHeaders(apiKey),
    body: init.body,
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const body = stripKey(await response.text(), apiKey);
  return { status: response.status, body };
}

function apolloHeaders(apiKey: string): HeadersInit {
  return {
    "Content-Type": "application/json",
    "Cache-Control": "no-cache",
    "x-api-key": apiKey,
  };
}

function stripKey(value: string, apiKey: string): string {
  return apiKey ? value.split(apiKey).join("[key]") : value;
}

function parseJson(body: string): unknown {
  if (!body) return null;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}

function uniqueLabels(labels: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const label of labels) {
    const trimmed = label.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function preferName(current: string, next: string, id: string): string {
  if (current && current !== id) return current;
  return next || current || id;
}

function cleanDomain(value: string | null): string | null {
  if (!value) return null;
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    ?.replace(/^www\./, "");
  return host || null;
}

function industryText(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (!Array.isArray(value)) return null;
  const first = value.find((item) => typeof item === "string" && item.trim());
  return typeof first === "string" ? first.trim() : null;
}

function employeeText(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.round(value));
  return text(value);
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
