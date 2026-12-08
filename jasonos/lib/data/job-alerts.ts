// Job Alerts — listings harvested from a Gmail folder (cron + Scan now),
// matched against editable keyword capsules on the Job Alerts page.

import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { listJobAlertKeywords } from "@/lib/server-actions/job-alert-keywords";
import { getJobAlertHarvestState, type JobAlertHarvestResult } from "@/lib/data/job-alert-harvest";
import { resolveOpportunityLinks } from "@/lib/data/job-opportunity-links";
import {
  isDigestOnlyTitle,
  normalizeOpportunityFields,
} from "@/lib/data/parse-job-opportunity";
import { dedupeOpportunities } from "@/lib/data/job-opportunity-dedup";
import { matchKeywords } from "@/lib/data/job-alert-match";
import {
  getPeopleAtCompanies,
  normalizeCompanyName,
} from "@/lib/data/job-alert-people";
import { isGmailConnected } from "@/lib/integrations/gmail";
import { etToday } from "@/lib/dates";
import type {
  JobAlertsView,
  JobOpportunity,
  JobOpportunityStatus,
} from "@/lib/data/job-alerts-types";

export type { JobOpportunity, JobAlertsView } from "@/lib/data/job-alerts-types";

export interface JobAlertsData {
  opportunities: JobOpportunity[];
  counts: Record<JobAlertsView, number>;
  view: JobAlertsView;
  keywords: { id: string; keyword: string }[];
  lastScanDate: string | null;
  scannedBriefs: number;
  configured: boolean;
  gmailConnected: boolean;
  folderName: string | null;
  harvestError: string | null;
  accountEmail: string | null;
  lastResult: JobAlertHarvestResult | null;
}

function hasConfig(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

function dayFromIso(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso.slice(0, 10);
  return new Date(t).toISOString().slice(0, 10);
}

function emptyCounts(): Record<JobAlertsView, number> {
  return { new: 0, all: 0, pursuing: 0, snoozed: 0, passed: 0 };
}

type OpportunityRow = {
  id: string;
  title: string;
  company: string | null;
  location: string | null;
  compensation: string | null;
  parser: string | null;
  status: string | null;
  snoozed_until: string | null;
  todo_id: string | null;
  job_url: string | null;
  gmail_url: string | null;
  gmail_thread_id: string | null;
  account_email: string | null;
  received_at: string;
  first_seen_at: string;
};

type MappedOpp = JobOpportunity & { storedStatus: JobOpportunityStatus };

function asStatus(raw: string | null | undefined): JobOpportunityStatus {
  if (raw === "pursuing" || raw === "snoozed" || raw === "passed") return raw;
  return "new";
}

function effectiveStatus(
  status: JobOpportunityStatus,
  snoozedUntil: string | null,
  today: string
): JobOpportunityStatus {
  if (status === "snoozed" && snoozedUntil && snoozedUntil <= today) return "new";
  return status;
}

function parseView(raw: string | null | undefined): JobAlertsView {
  if (
    raw === "all" ||
    raw === "pursuing" ||
    raw === "snoozed" ||
    raw === "passed"
  ) {
    return raw;
  }
  return "new";
}

export async function getJobAlerts(
  viewInput: string | null | undefined = "new"
): Promise<JobAlertsData> {
  const view = parseView(viewInput);
  const empty: JobAlertsData = {
    opportunities: [],
    counts: emptyCounts(),
    view,
    keywords: [],
    lastScanDate: null,
    scannedBriefs: 0,
    configured: hasConfig(),
    gmailConnected: false,
    folderName: null,
    harvestError: null,
    accountEmail: null,
    lastResult: null,
  };
  if (!hasConfig()) return empty;

  const [keywords, harvest, gmailConnected] = await Promise.all([
    listJobAlertKeywords(),
    getJobAlertHarvestState(),
    isGmailConnected(),
  ]);
  const keywordStrings = keywords.map((k) => k.keyword);
  const today = etToday();
  const cutoff = new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - 30);
  const cutoffIso = cutoff.toISOString();

  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("job_opportunities")
    .select(
      "id,title,company,location,compensation,parser,status,snoozed_until,todo_id,job_url,gmail_url,gmail_thread_id,account_email,received_at,first_seen_at"
    )
    .is("deleted_at", null)
    .or(`received_at.gte.${cutoffIso},status.neq.new`)
    .order("received_at", { ascending: false })
    .limit(2000);

  if (error) {
    console.warn("[job-alerts] load failed:", error.message);
    return {
      ...empty,
      keywords,
      gmailConnected,
      folderName: harvest.labelName,
      harvestError: harvest.error ?? error.message,
      lastScanDate: harvest.lastRunAt,
      accountEmail: harvest.accountEmail,
      lastResult: harvest.lastResult,
    };
  }

  const mapped: MappedOpp[] = ((data ?? []) as OpportunityRow[])
    .map((row) => {
      const links = resolveOpportunityLinks(
        row.job_url,
        row.gmail_url,
        row.gmail_thread_id,
        row.account_email
      );
      const storedStatus = asStatus(row.status);
      const snoozedUntil = row.snoozed_until ?? null;
      const status = effectiveStatus(storedStatus, snoozedUntil, today);

      let title = row.title;
      let company = row.company;
      let compensation = row.compensation;
      if (!row.parser) {
        const normalized = normalizeOpportunityFields(
          row.title,
          row.company,
          row.compensation
        );
        title = normalized.title;
        company = normalized.company;
        compensation = normalized.compensation;
      }

      return {
        id: row.id,
        briefDate: dayFromIso(row.received_at || row.first_seen_at),
        title,
        company,
        location: row.location ?? null,
        compensation,
        status,
        storedStatus,
        snoozedUntil,
        url: links.url,
        jobUrl: links.jobUrl,
        gmailUrl: links.gmailUrl,
        matchedKeywords: matchKeywords(title, keywordStrings),
        people: [],
      };
    })
    .filter((row) => {
      if (row.jobUrl) return true;
      return !isDigestOnlyTitle(row.title);
    });

  const byId = new Map(mapped.map((row) => [row.id, row]));
  const forDedupe: JobOpportunity[] = mapped.map((row) => {
    const copy: JobOpportunity = {
      id: row.id,
      briefDate: row.briefDate,
      title: row.title,
      company: row.company,
      location: row.location,
      compensation: row.compensation,
      status: row.status,
      snoozedUntil: row.snoozedUntil,
      url: row.url,
      jobUrl: row.jobUrl,
      gmailUrl: row.gmailUrl,
      matchedKeywords: row.matchedKeywords,
      people: row.people,
    };
    return copy;
  });
  const deduped = dedupeOpportunities(forDedupe);

  deduped.sort((a, b) => {
    if (a.briefDate !== b.briefDate) return a.briefDate < b.briefDate ? 1 : -1;
    const aRich = (a.compensation ? 0 : 1) + (a.company ? 0 : 1);
    const bRich = (b.compensation ? 0 : 1) + (b.company ? 0 : 1);
    if (aRich !== bRich) return aRich - bRich;
    return a.title.localeCompare(b.title);
  });

  const keywordsEmpty = keywordStrings.length === 0;
  const buckets: Record<JobAlertsView, JobOpportunity[]> = {
    new: [],
    all: [],
    pursuing: [],
    snoozed: [],
    passed: [],
  };

  for (const row of deduped) {
    const original = byId.get(row.id);
    const storedStatus = original?.storedStatus ?? row.status;
    const snoozedUntil = row.snoozedUntil;

    if (row.status === "new") {
      buckets.all.push(row);
      if (keywordsEmpty || row.matchedKeywords.length > 0) {
        buckets.new.push(row);
      }
    }
    if (row.status === "pursuing") buckets.pursuing.push(row);
    if (row.status === "passed") buckets.passed.push(row);
    if (storedStatus === "snoozed" && snoozedUntil && snoozedUntil > today) {
      buckets.snoozed.push({ ...row, status: "snoozed" });
    }
  }

  let opportunities = buckets[view];

  if (view === "pursuing") {
    const companies = [
      ...new Set(
        opportunities
          .map((o) => o.company?.trim())
          .filter((c): c is string => Boolean(c))
      ),
    ];
    const peopleByNorm = await getPeopleAtCompanies(companies);
    opportunities = opportunities.map((row) => {
      if (!row.company) return row;
      const people = peopleByNorm.get(normalizeCompanyName(row.company)) ?? [];
      return {
        ...row,
        people: people.map((p) => ({
          id: p.id,
          name: p.name,
          title: p.title,
          linkedinUrl: p.linkedinUrl,
        })),
      };
    });
  }

  return {
    opportunities,
    counts: {
      new: buckets.new.length,
      all: buckets.all.length,
      pursuing: buckets.pursuing.length,
      snoozed: buckets.snoozed.length,
      passed: buckets.passed.length,
    },
    view,
    keywords,
    lastScanDate: harvest.lastRunAt,
    scannedBriefs: harvest.lastResult?.scanned ?? 0,
    configured: true,
    gmailConnected,
    folderName: harvest.labelName,
    harvestError: harvest.error,
    accountEmail: harvest.accountEmail,
    lastResult: harvest.lastResult,
  };
}
