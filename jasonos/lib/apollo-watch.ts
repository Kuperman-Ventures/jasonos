import "server-only";

import { resolveAccount, setWatchLabel, findWatchLabelId } from "@/lib/apollo-accounts";
import { companyDomainFromEmail } from "@/lib/meeting-prep/personal-domains";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { etToday } from "@/lib/dates";
import {
  companiesNamedIn,
  companyKey,
  isQueueIntent,
  isSentOutreach,
  isStale,
  wouldExceedCap,
  WATCH_LABEL,
  type NamedCompany,
} from "@/lib/apollo-watch-rules";

export type WatchCompany = { key: string; domain: string | null; name: string };

export type WatchStatus = {
  name: string;
  domain: string | null;
  watchedSince: string | null;
};

export type WatchPanel = {
  watchedCount: number;
  capWarning: string | null;
  labelUrl: string | null;
  apolloOnly: { name: string; domain: string | null }[];
};

export type WatchLogEntry = { company: string; action: string; reason: string; at: string };

const CAP_REASON = "Website watch is at 150 accounts";

export async function watchContact(contactId: string, reason: string): Promise<void> {
  const company = await companyForContact(contactId);
  if (!company) return;
  await requestWatch(company, reason);
}

export async function unwatchContact(contactId: string, reason: string): Promise<void> {
  const company = await companyForContact(contactId);
  if (!company) return;
  await requestUnwatch(company, reason);
}

export async function watchNamedCompanies(track: string | null | undefined, text: string, reason: string): Promise<void> {
  if ((track ?? "").trim().toLowerCase() !== "advisors") return;
  const companies = await loadCompanyNames();
  for (const company of companiesNamedIn(text, companies)) {
    const key = companyKey(company.domain, company.name);
    if (!key) continue;
    await requestWatch({ key, domain: company.domain, name: company.name }, reason);
  }
}

export async function noteSentTouches(
  touches: Array<{ contact_id: string; channel: string | null; direction: string | null }>
): Promise<void> {
  const ids = [
    ...new Set(
      touches
        .filter((touch) => isSentOutreach(touch.channel, touch.direction))
        .map((touch) => touch.contact_id)
        .filter(Boolean)
    ),
  ];
  if (!ids.length) return;
  if (ids.length > 3) {
    for (const contactId of ids) {
      const company = await companyForContact(contactId);
      if (company) await enqueue(company, "add", "outreach email or LinkedIn message sent");
    }
    return;
  }
  for (const contactId of ids) {
    await watchContact(contactId, "outreach email or LinkedIn message sent");
  }
}

export async function requestWatch(company: WatchCompany, reason: string): Promise<void> {
  try {
    await rememberActivity(company);
    const state = await readState(company.key);
    if (state?.watching) return;
    const count = await currentLabelCount();
    if (wouldExceedCap(count, 1)) {
      await skipForCap(company);
      return;
    }
    await applyNow(company, "add", reason);
  } catch (error) {
    await enqueue(company, "add", reason, errorText(error));
  }
}

export async function requestUnwatch(company: WatchCompany, reason: string): Promise<void> {
  try {
    await clearJobs(company.key, "add");
    const state = await readState(company.key);
    if (!state?.watching && !state?.apollo_account_id) return;
    await applyNow(company, "remove", reason);
  } catch (error) {
    await enqueue(company, "remove", reason, errorText(error));
  }
}

export async function unwatchRecruiter(recruiterId: string, reason: string): Promise<void> {
  const sb = createServiceRoleClient();
  const { data: contact } = await sb
    .from("contacts")
    .select("id")
    .filter("source_ids->>recruiter_pipeline_id", "eq", recruiterId)
    .limit(1)
    .maybeSingle();
  if (contact?.id) {
    await unwatchContact(String(contact.id), reason);
    return;
  }
  const { createPublicServiceRoleClient } = await import("@/lib/supabase/server");
  const pub = createPublicServiceRoleClient();
  const { data: recruiter } = await pub.from("rr_recruiters").select("firm").eq("id", recruiterId).maybeSingle();
  const company = keyed(null, recruiter?.firm ? String(recruiter.firm) : null);
  if (company) await requestUnwatch(company, reason);
}

export async function watchStatusFor(input: {
  contactId?: string | null;
  name?: string | null;
  domain?: string | null;
}): Promise<WatchStatus> {
  const company = input.contactId
    ? await companyForContact(input.contactId)
    : keyed(input.domain ?? null, input.name ?? null);
  if (!company) return { name: input.name ?? "", domain: input.domain ?? null, watchedSince: null };
  const state = await readState(company.key);
  return {
    name: state?.name || company.name,
    domain: state?.domain || company.domain,
    watchedSince: state?.watching ? state.watched_since : null,
  };
}

export async function recentWatchLog(limit = 20): Promise<WatchLogEntry[]> {
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("apollo_watch_log")
    .select("company, action, reason, at")
    .order("at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    company: String(row.company ?? ""),
    action: String(row.action ?? ""),
    reason: String(row.reason ?? ""),
    at: String(row.at ?? ""),
  }));
}

export async function loadWatchPanel(): Promise<WatchPanel> {
  const sb = createServiceRoleClient();
  const [labeled, watching] = await Promise.all([
    sb.from("apollo_watch_accounts").select("apollo_account_id, name, domain, labels"),
    sb.from("apollo_watch_state").select("apollo_account_id").eq("watching", true),
  ]);
  if (labeled.error) throw new Error(labeled.error.message);
  if (watching.error) throw new Error(watching.error.message);
  const watchingIds = new Set(
    (watching.data ?? []).map((row) => String(row.apollo_account_id ?? "")).filter(Boolean)
  );
  const onLabel = (labeled.data ?? []).filter((row) => hasWatchLabel(row.labels));
  const apolloOnly = onLabel
    .filter((row) => !watchingIds.has(String(row.apollo_account_id ?? "")))
    .map((row) => ({
      name: String(row.name ?? row.domain ?? "Untitled"),
      domain: row.domain ? String(row.domain) : null,
    }));
  let labelUrl: string | null = null;
  try {
    const id = await findWatchLabelId();
    if (id) labelUrl = `https://app.apollo.io/#/companies?accountLabelIds[]=${encodeURIComponent(id)}`;
  } catch (error) {
    console.warn("[apollo-watch] label link", errorText(error));
  }
  return {
    watchedCount: onLabel.length,
    capWarning:
      onLabel.length >= 150
        ? "The Website watch list is full at 150 accounts. New companies are not being added."
        : null,
    labelUrl,
    apolloOnly,
  };
}

export async function maintainApolloWatch(): Promise<{ retried: number; removed: number; watched: number }> {
  const retried = await drainJobs();
  const removed = await sweepStale();
  const panel = await loadWatchPanel();
  console.info(
    "[apollo-watch] maintenance",
    `${retried} retried, ${removed} removed for 90 quiet days, ${panel.watchedCount} on the label`
  );
  return { retried, removed, watched: panel.watchedCount };
}

async function applyNow(company: WatchCompany, action: "add" | "remove", reason: string): Promise<void> {
  const account = await resolveAccount(company.domain, company.name);
  await setWatchLabel(account.id, action);
  const now = new Date().toISOString();
  const sb = createServiceRoleClient();
  const { error } = await sb.from("apollo_watch_state").upsert(
    {
      company_key: company.key,
      domain: account.domain || company.domain,
      name: account.name || company.name,
      apollo_account_id: account.id,
      watching: action === "add",
      watched_since: action === "add" ? now : null,
      last_activity_at: now,
      cap_skipped_at: null,
      updated_at: now,
    },
    { onConflict: "company_key" }
  );
  if (error) throw new Error(error.message);
  if (action === "remove") {
    await sb
      .from("apollo_watch_state")
      .update({ watching: false, watched_since: null, updated_at: now })
      .eq("company_key", company.key);
  }
  await writeLog(account.name || company.name || company.domain || company.key, action, reason);
  await clearJobs(company.key, action);
}

async function drainJobs(): Promise<number> {
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("apollo_watch_jobs")
    .select("id, company_key, domain, name, action, reason, attempts")
    .order("created_at", { ascending: true })
    .limit(40);
  if (error) throw new Error(error.message);
  let done = 0;
  for (const job of data ?? []) {
    const company = {
      key: String(job.company_key),
      domain: job.domain ? String(job.domain) : null,
      name: String(job.name ?? ""),
    };
    try {
      if (job.action === "remove") await applyNow(company, "remove", String(job.reason ?? ""));
      else {
        const count = await currentLabelCount();
        if (wouldExceedCap(count, 1)) {
          await skipForCap(company);
        } else {
          await applyNow(company, "add", String(job.reason ?? ""));
        }
      }
      done += 1;
    } catch (error) {
      await sb
        .from("apollo_watch_jobs")
        .update({ attempts: Number(job.attempts ?? 0) + 1, last_error: errorText(error).slice(0, 300) })
        .eq("id", job.id);
      console.warn("[apollo-watch] retry", errorText(error));
    }
  }
  return done;
}

async function sweepStale(): Promise<number> {
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("apollo_watch_state")
    .select("company_key, domain, name, last_activity_at")
    .eq("watching", true);
  if (error) throw new Error(error.message);
  const today = etToday();
  let removed = 0;
  for (const row of data ?? []) {
    const company = {
      key: String(row.company_key),
      domain: row.domain ? String(row.domain) : null,
      name: String(row.name ?? ""),
    };
    const activity = await latestActivity(company, row.last_activity_at ? String(row.last_activity_at) : null);
    if (!isStale(activity, today)) continue;
    try {
      await requestUnwatch(company, "no JasonOS activity for 90 days");
      console.info("[apollo-watch] removed", company.name || company.domain || company.key);
      removed += 1;
    } catch (error) {
      console.warn("[apollo-watch] sweep", errorText(error));
    }
  }
  return removed;
}

async function latestActivity(company: WatchCompany, stored: string | null): Promise<string | null> {
  const sb = createServiceRoleClient();
  const contactIds = await contactIdsForCompany(company);
  const stamps = [stored];
  if (contactIds.length) {
    const [touches, meetings, notes] = await Promise.all([
      sb.from("contact_touches").select("touched_at").in("contact_id", contactIds).order("touched_at", { ascending: false }).limit(1),
      sb.from("meetings").select("held_at, scheduled_at, updated_at").in("contact_id", contactIds).order("updated_at", { ascending: false }).limit(1),
      sb.from("notes_timeline").select("created_at").in("contact_id", contactIds).order("created_at", { ascending: false }).limit(1),
    ]);
    stamps.push(touches.data?.[0]?.touched_at ? String(touches.data[0].touched_at) : null);
    const meeting = meetings.data?.[0];
    stamps.push(meeting?.held_at ? String(meeting.held_at) : null);
    stamps.push(meeting?.scheduled_at ? String(meeting.scheduled_at) : null);
    stamps.push(notes.data?.[0]?.created_at ? String(notes.data[0].created_at) : null);
  }
  if (company.name) {
    const pattern = `%${company.name.replaceAll("%", "")}%`;
    const [cards, todos] = await Promise.all([
      sb.from("cards").select("created_at").eq("track", "advisors").ilike("title", pattern).order("created_at", { ascending: false }).limit(1),
      sb.from("todos").select("created_at").eq("track", "advisors").ilike("title", pattern).order("created_at", { ascending: false }).limit(1),
    ]);
    stamps.push(cards.data?.[0]?.created_at ? String(cards.data[0].created_at) : null);
    stamps.push(todos.data?.[0]?.created_at ? String(todos.data[0].created_at) : null);
  }
  return stamps.filter(Boolean).sort().at(-1) ?? null;
}

async function contactIdsForCompany(company: WatchCompany): Promise<string[]> {
  const sb = createServiceRoleClient();
  const ids = new Set<string>();
  if (company.domain) {
    const { data: companies } = await sb.from("companies").select("id").eq("domain", company.domain);
    const companyIds = (companies ?? []).map((row) => String(row.id));
    if (companyIds.length) {
      const { data: contacts } = await sb.from("contacts").select("id").in("company_id", companyIds);
      for (const row of contacts ?? []) ids.add(String(row.id));
    }
  }
  if (company.name) {
    const { data: companies } = await sb.from("companies").select("id").ilike("name", company.name);
    const companyIds = (companies ?? []).map((row) => String(row.id));
    if (companyIds.length) {
      const { data: contacts } = await sb.from("contacts").select("id").in("company_id", companyIds);
      for (const row of contacts ?? []) ids.add(String(row.id));
    }
  }
  return [...ids];
}

async function companyForContact(contactId: string): Promise<WatchCompany | null> {
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("contacts")
    .select("emails, company_id")
    .eq("id", contactId)
    .maybeSingle();
  if (error || !data) return null;
  let name = "";
  let domain: string | null = null;
  if (data.company_id) {
    const { data: company } = await sb.from("companies").select("name, domain").eq("id", data.company_id).maybeSingle();
    name = String(company?.name ?? "");
    domain = company?.domain ? String(company.domain) : null;
  }
  if (!domain) {
    const emails = Array.isArray(data.emails) ? data.emails.map(String) : [];
    domain = emails.map((email) => companyDomainFromEmail(email)).find(Boolean) ?? null;
  }
  return keyed(domain, name);
}

function keyed(domain: string | null, name: string | null): WatchCompany | null {
  const key = companyKey(domain, name);
  if (!key) return null;
  return { key, domain: domain ? domain.trim().toLowerCase() : null, name: (name ?? "").trim() };
}

async function loadCompanyNames(): Promise<NamedCompany[]> {
  const sb = createServiceRoleClient();
  const { data, error } = await sb.from("companies").select("name, domain").limit(500);
  if (error) return [];
  return (data ?? []).map((row) => ({
    name: String(row.name ?? ""),
    domain: row.domain ? String(row.domain) : null,
  }));
}

async function currentLabelCount(): Promise<number> {
  const sb = createServiceRoleClient();
  const { data, error } = await sb.from("apollo_watch_accounts").select("apollo_account_id, labels");
  if (error) throw new Error(error.message);
  const labeled = new Set(
    (data ?? []).filter((row) => hasWatchLabel(row.labels)).map((row) => String(row.apollo_account_id))
  );
  const { data: local } = await sb.from("apollo_watch_state").select("apollo_account_id").eq("watching", true);
  for (const row of local ?? []) {
    if (row.apollo_account_id) labeled.add(String(row.apollo_account_id));
  }
  return labeled.size;
}

async function rememberActivity(company: WatchCompany): Promise<void> {
  const sb = createServiceRoleClient();
  const now = new Date().toISOString();
  await sb.from("apollo_watch_state").upsert(
    {
      company_key: company.key,
      domain: company.domain,
      name: company.name,
      last_activity_at: now,
      updated_at: now,
    },
    { onConflict: "company_key" }
  );
}

async function skipForCap(company: WatchCompany): Promise<void> {
  const sb = createServiceRoleClient();
  const now = new Date().toISOString();
  await sb.from("apollo_watch_state").upsert(
    {
      company_key: company.key,
      domain: company.domain,
      name: company.name,
      watching: false,
      cap_skipped_at: now,
      updated_at: now,
    },
    { onConflict: "company_key" }
  );
  await writeLog(company.name || company.domain || company.key, "skipped", CAP_REASON);
  await clearJobs(company.key, "add");
  console.warn("[apollo-watch] cap", company.name || company.domain || company.key);
}

async function enqueue(company: WatchCompany, action: "add" | "remove", reason: string, lastError?: string): Promise<void> {
  const sb = createServiceRoleClient();
  await sb.from("apollo_watch_jobs").delete().eq("company_key", company.key).eq("action", action);
  const { error } = await sb.from("apollo_watch_jobs").insert({
    company_key: company.key,
    domain: company.domain,
    name: company.name,
    action,
    reason,
    last_error: lastError ?? null,
  });
  if (error) console.error("[apollo-watch] queue", error.message);
  else console.warn("[apollo-watch] queued", action, company.name || company.key, lastError ?? "");
}

async function clearJobs(companyKeyValue: string, action: string): Promise<void> {
  const sb = createServiceRoleClient();
  await sb.from("apollo_watch_jobs").delete().eq("company_key", companyKeyValue).eq("action", action);
}

async function writeLog(company: string, action: string, reason: string): Promise<void> {
  const sb = createServiceRoleClient();
  const { error } = await sb.from("apollo_watch_log").insert({
    company,
    action,
    reason,
    at: new Date().toISOString(),
  });
  if (error) console.error("[apollo-watch] log", error.message);
}

type StateRow = {
  watching: boolean;
  watched_since: string | null;
  apollo_account_id: string | null;
  name: string;
  domain: string | null;
};

async function readState(key: string): Promise<StateRow | null> {
  const sb = createServiceRoleClient();
  const { data } = await sb
    .from("apollo_watch_state")
    .select("watching, watched_since, apollo_account_id, name, domain")
    .eq("company_key", key)
    .maybeSingle();
  if (!data) return null;
  return {
    watching: Boolean(data.watching),
    watched_since: data.watched_since ? String(data.watched_since) : null,
    apollo_account_id: data.apollo_account_id ? String(data.apollo_account_id) : null,
    name: String(data.name ?? ""),
    domain: data.domain ? String(data.domain) : null,
  };
}

function hasWatchLabel(labels: unknown): boolean {
  return Array.isArray(labels) && labels.some((label) => String(label).toLowerCase() === WATCH_LABEL.toLowerCase());
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export { isQueueIntent };
