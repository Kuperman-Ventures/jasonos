import "server-only";

import { resolveStoredApiKey } from "@/lib/integrations/stored-api-key";
import { createServiceRoleClient } from "@/lib/supabase/server";
import {
  accountHit,
  cleanDomain,
  companyKey,
  normalizeName,
  pickAccount,
  WATCH_LABEL,
  type ApolloAccountHit,
} from "@/lib/apollo-watch-rules";

const ACCOUNTS_SEARCH = "https://api.apollo.io/api/v1/accounts/search";
const ACCOUNTS_CREATE = "https://api.apollo.io/api/v1/accounts";
const LABELS_URL = "https://api.apollo.io/api/v1/labels";
const ADD_LABEL = "https://api.apollo.io/api/v1/labels/add_entity_ids_to_label_names";
const REMOVE_LABEL = "https://api.apollo.io/api/v1/labels/remove_entity_ids_from_label_names";

export type ResolvedAccount = ApolloAccountHit & { companyKey: string };

export async function resolveAccount(
  domain: string | null,
  name: string | null
): Promise<ResolvedAccount> {
  const key = companyKey(domain, name);
  if (!key) throw new Error("A company needs a domain or a name before Apollo can watch it.");
  const cached = await readCachedAccount(key);
  if (cached) return cached;

  const apiKey = await apolloKey();
  const host = cleanDomain(domain);
  const label = (name ?? "").trim() || host || key;
  const byDomain = host ? await searchAccounts(apiKey, { q_organization_domains_list: [host] }) : [];
  const domainHit = pickAccount(byDomain, host, label);
  const hit =
    domainHit ??
    pickAccount(await searchAccounts(apiKey, { q_organization_name: label }), host, label) ??
    (await createAccount(apiKey, label, host));
  const resolved: ResolvedAccount = { ...hit, companyKey: key, name: hit.name || label, domain: hit.domain || host };
  await writeCachedAccount(resolved);
  return resolved;
}

export async function findWatchLabelId(apiKey?: string): Promise<string | null> {
  const key = apiKey ?? (await apolloKey());
  const listed = await apolloFetch(key, LABELS_URL, { method: "GET" });
  if (listed.status < 200 || listed.status >= 300) {
    throw new Error(`Apollo labels returned ${listed.status}.`);
  }
  return labelId(listed.body, WATCH_LABEL);
}

export async function ensureWatchLabel(apiKey?: string): Promise<string> {
  const key = apiKey ?? (await apolloKey());
  const existing = await findWatchLabelId(key);
  if (existing) return existing;
  const created = await apolloFetch(key, LABELS_URL, {
    method: "POST",
    body: JSON.stringify({ name: WATCH_LABEL, modality: "accounts" }),
  });
  if (created.status === 422) {
    const again = await findWatchLabelId(key);
    if (again) return again;
  }
  if (created.status < 200 || created.status >= 300) {
    throw new Error(`Apollo labels returned ${created.status}.`);
  }
  const id = labelId(created.body, WATCH_LABEL);
  if (!id) throw new Error("Apollo created the Website watch list without an id.");
  return id;
}

export async function setWatchLabel(accountId: string, action: "add" | "remove"): Promise<void> {
  const apiKey = await apolloKey();
  await ensureWatchLabel(apiKey);
  const url = action === "add" ? ADD_LABEL : REMOVE_LABEL;
  const response = await apolloFetch(apiKey, url, {
    method: "POST",
    body: JSON.stringify({
      entity_ids: [accountId],
      label_names: [WATCH_LABEL],
      modality: "accounts",
    }),
  });
  if (response.status === 429) throw new Error("Apollo rate limit");
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Apollo labels returned ${response.status}. ${response.body.slice(0, 180)}`);
  }
}

export async function apolloKey(): Promise<string> {
  const key = await resolveStoredApiKey("apollo", "APOLLO_API_KEY");
  if (!key) throw new Error("Paste an Apollo API key in Settings.");
  return key;
}

async function searchAccounts(apiKey: string, body: Record<string, unknown>): Promise<unknown[]> {
  const response = await apolloFetch(apiKey, ACCOUNTS_SEARCH, {
    method: "POST",
    body: JSON.stringify({ ...body, page: 1, per_page: 25 }),
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Apollo account search returned ${response.status}. ${response.body.slice(0, 180)}`);
  }
  const root = parseRecord(response.body);
  return Array.isArray(root?.accounts) ? root.accounts : [];
}

async function createAccount(apiKey: string, name: string, domain: string | null): Promise<ApolloAccountHit> {
  const response = await apolloFetch(apiKey, ACCOUNTS_CREATE, {
    method: "POST",
    body: JSON.stringify({ name, domain: domain ?? undefined }),
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Apollo account create returned ${response.status}. ${response.body.slice(0, 180)}`);
  }
  const root = parseRecord(response.body);
  const hit = accountHit(root?.account) ?? accountHit(root) ?? pickAccount(Array.isArray(root?.accounts) ? root.accounts : [], domain, name);
  if (!hit) throw new Error("Apollo created an account without an id.");
  return { ...hit, name: hit.name || name, domain: hit.domain || domain };
}

async function readCachedAccount(key: string): Promise<ResolvedAccount | null> {
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("apollo_account_map")
    .select("company_key, domain, name, apollo_account_id, organization_id")
    .eq("company_key", key)
    .maybeSingle();
  if (error || !data?.apollo_account_id) return null;
  return {
    companyKey: String(data.company_key),
    id: String(data.apollo_account_id),
    organizationId: data.organization_id ? String(data.organization_id) : null,
    name: String(data.name ?? ""),
    domain: data.domain ? String(data.domain) : null,
  };
}

async function writeCachedAccount(account: ResolvedAccount): Promise<void> {
  const sb = createServiceRoleClient();
  const { error } = await sb.from("apollo_account_map").upsert(
    {
      company_key: account.companyKey,
      domain: account.domain,
      name: account.name,
      apollo_account_id: account.id,
      organization_id: account.organizationId,
      resolved_at: new Date().toISOString(),
    },
    { onConflict: "company_key" }
  );
  if (error) throw new Error(error.message);
}

async function apolloFetch(
  apiKey: string,
  url: string,
  init: { method: string; body?: string }
): Promise<{ status: number; body: string }> {
  const response = await fetch(url, {
    method: init.method,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-cache",
      "x-api-key": apiKey,
    },
    body: init.body,
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await response.text()).split(apiKey).join("[key]");
  return { status: response.status, body };
}

function labelId(body: string, name: string): string | null {
  const wanted = normalizeName(name);
  const root = parseJson(body);
  const candidates: unknown[] = [];
  if (Array.isArray(root)) candidates.push(...root);
  const recordRoot = parseRecord(body);
  if (recordRoot) {
    for (const key of ["labels", "label"]) {
      const value = recordRoot[key];
      if (Array.isArray(value)) candidates.push(...value);
      else if (value) candidates.push(value);
    }
    if (normalizeName(text(recordRoot.name)) === wanted) return text(recordRoot.id);
  }
  for (const item of candidates) {
    const row = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
    if (!row) continue;
    if (normalizeName(text(row.name)) === wanted && text(row.id)) return text(row.id);
  }
  return null;
}

function parseRecord(body: string): Record<string, unknown> | null {
  const value = parseJson(body);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function parseJson(body: string): unknown {
  if (!body) return null;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
