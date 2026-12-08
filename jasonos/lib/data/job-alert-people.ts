// Company-name normalization and contact lookup for Job Alerts triage.
// normalizeCompanyName stays importable from tests (no server-only / next headers).

import { resolveContactFirm } from "@/lib/outreach/contact-firm";

const TRAILING_SUFFIX_RE =
  /\b(?:inc|llc|ltd|corp|corporation|co|company|plc|group|holdings)\.?$/i;

/** Lowercase, strip punctuation/suffixes so firm names compare cleanly. */
export function normalizeCompanyName(s: string): string {
  let out = s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Drop trailing legal / corporate suffixes one at a time.
  for (let i = 0; i < 3; i++) {
    const next = out.replace(TRAILING_SUFFIX_RE, "").trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

export type JobAlertPerson = {
  id: string;
  name: string;
  title: string | null;
  linkedinUrl: string | null;
  company: string;
};

/**
 * Contacts whose firm (company row or firm: tag) matches a listing company
 * after normalizeCompanyName — exact match only.
 */
export async function getPeopleAtCompanies(
  companies: string[]
): Promise<Map<string, JobAlertPerson[]>> {
  const wanted = new Map<string, string>();
  for (const company of companies) {
    const key = normalizeCompanyName(company);
    if (key) wanted.set(key, company);
  }
  const byNorm = new Map<string, JobAlertPerson[]>();
  if (wanted.size === 0) return byNorm;

  const { createServiceRoleClient } = await import("@/lib/supabase/server");
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("contacts")
    .select("id, name, title, linkedin_url, tags, companies(name)")
    .limit(5000);
  if (error) {
    console.warn("[job-alert-people] load failed:", error.message);
    return byNorm;
  }

  for (const row of data ?? []) {
    const companyJoin = row.companies as
      | { name?: string }
      | { name?: string }[]
      | null;
    const companyName = Array.isArray(companyJoin)
      ? companyJoin[0]?.name
      : companyJoin?.name;
    const firm = resolveContactFirm(
      companyName ?? null,
      (row.tags as string[] | null) ?? null
    );
    if (!firm) continue;
    const key = normalizeCompanyName(firm);
    if (!wanted.has(key)) continue;
    const list = byNorm.get(key) ?? [];
    list.push({
      id: row.id as string,
      name: (row.name as string) || "Unknown",
      title: (row.title as string | null) ?? null,
      linkedinUrl: (row.linkedin_url as string | null) ?? null,
      company: wanted.get(key)!,
    });
    byNorm.set(key, list);
  }

  return byNorm;
}
