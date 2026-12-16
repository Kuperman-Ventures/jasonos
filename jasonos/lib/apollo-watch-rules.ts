export const WATCH_LABEL = "Website watch";
export const WATCH_CAP = 150;
export const STALE_DAYS = 90;

const QUEUE_INTENTS = new Set(["network_growth", "network_maintenance", "browning_cold", "warm", "intel", "door", "pipeline", "role_inquiry"]);
const SENT_CHANNELS = new Set(["email", "linkedin"]);
const CLOSING = new Set(["closed", "won", "lost", "not_a_fit", "not a fit", "closed_no_response"]);

export type NamedCompany = { name: string; domain: string | null };

export function companyKey(domain: string | null | undefined, name: string | null | undefined): string | null {
  const host = cleanDomain(domain);
  if (host) return host;
  const normalized = normalizeName(name);
  return normalized ? `name:${normalized}` : null;
}

export function cleanDomain(value: string | null | undefined): string | null {
  if (!value) return null;
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    ?.replace(/^www\./, "");
  return host && host.includes(".") ? host : null;
}

export function normalizeName(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function isQueueIntent(intent: string | null | undefined): boolean {
  return QUEUE_INTENTS.has((intent ?? "").trim().toLowerCase());
}

export function isSentOutreach(channel: string | null | undefined, direction: string | null | undefined): boolean {
  const outbound = !direction || direction === "outbound";
  return outbound && SENT_CHANNELS.has((channel ?? "").trim().toLowerCase());
}

export function isClosingOutcome(status: string | null | undefined, note?: string | null): boolean {
  const normalized = (status ?? "").trim().toLowerCase().replaceAll("_", " ");
  if (CLOSING.has((status ?? "").trim().toLowerCase()) || CLOSING.has(normalized)) return true;
  return /\b(won|lost|not a fit)\b/i.test(note ?? "");
}

export function wouldExceedCap(currentCount: number, adding: number): boolean {
  return currentCount + adding > WATCH_CAP;
}

export function isStale(lastActivityIso: string | null | undefined, todayYmd: string): boolean {
  if (!lastActivityIso) return false;
  const activity = lastActivityIso.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(activity)) return false;
  const from = Date.parse(`${activity}T12:00:00Z`);
  const to = Date.parse(`${todayYmd}T12:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return false;
  const days = Math.round((to - from) / 86_400_000);
  return days >= STALE_DAYS;
}

export function companiesNamedIn(text: string, companies: NamedCompany[]): NamedCompany[] {
  const haystack = text.toLowerCase();
  const matches = companies
    .filter((company) => {
      const name = normalizeName(company.name);
      return name.length >= 4 && haystack.includes(name);
    })
    .sort((a, b) => b.name.length - a.name.length);
  const kept: NamedCompany[] = [];
  for (const company of matches) {
    const name = normalizeName(company.name);
    if (kept.some((existing) => normalizeName(existing.name).includes(name) && normalizeName(existing.name) !== name)) {
      continue;
    }
    kept.push(company);
  }
  return kept;
}

export type ApolloAccountHit = {
  id: string;
  organizationId: string | null;
  name: string;
  domain: string | null;
};

export function pickAccount(rows: unknown[], domain: string | null, name: string | null): ApolloAccountHit | null {
  const wantedDomain = cleanDomain(domain);
  const wantedName = normalizeName(name);
  const parsed = rows.flatMap((row) => {
    const hit = accountHit(row);
    return hit ? [hit] : [];
  });
  if (wantedDomain) {
    const domainHit = parsed.find((row) => cleanDomain(row.domain) === wantedDomain);
    if (domainHit) return domainHit;
  }
  if (wantedName) {
    const exact = parsed.find((row) => normalizeName(row.name) === wantedName);
    if (exact) return exact;
  }
  return null;
}

export function accountHit(value: unknown): ApolloAccountHit | null {
  const row = record(value);
  if (!row) return null;
  const nested = record(row.account);
  const source = nested ?? row;
  const id = text(source.id);
  if (!id) return null;
  const organization = record(source.organization);
  return {
    id,
    organizationId: text(source.organization_id) || text(organization?.id),
    name: text(source.name) || text(row.name) || "",
    domain: cleanDomain(text(source.domain) || text(source.primary_domain) || text(row.domain)),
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
