// Harvest job listings from a Gmail folder (label) into jasonos.job_opportunities.
// Independent of the morning-brief publisher. Re-runs skip already-seen messages.
// Sync never deletes rows. Listings stay until Jason removes them (soft-delete).
// Soft-deleted fingerprints are not resurrected on a later scan.

import "server-only";

import {
  getGmailMessagesFull,
  listGmailLabels,
  listGmailMessages,
  type GmailLabel,
  type GmailThreadMessage,
} from "@/lib/integrations/gmail";
import { sanitizeGmailThreadUrl } from "@/lib/integrations/gmail-links";
import {
  extractCompensation,
  extractJobCards,
  pickJobListingUrl,
  sanitizeJobListingUrl,
} from "@/lib/integrations/job-listing-urls";
import { parseSourceCards } from "@/lib/integrations/job-alert-sources";
import {
  cleanJobAlertTitle,
  normalizeOpportunityFields,
  peelHiringPhrase,
} from "@/lib/data/parse-job-opportunity";
import {
  dedupeListingDrafts,
  opportunityFingerprint,
  type ListingDraft,
} from "@/lib/data/job-opportunity-dedup";
import {
  GOOGLE_GMAIL,
  listGoogleAccessTokens,
  type GoogleAccessToken,
} from "@/lib/integrations/google-tokens";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { appendSyncLog } from "@/lib/outreach/sync-log";

const LOOKBACK_DAYS = 30;
const FALLBACK_LOOKBACK_DAYS = 90;
const MAX_LIST = 1000;
const MAX_FETCH_PER_RUN = 50;
const SEEN_ID_CHUNK = 200;
const STATE_ID = "default";

export interface JobAlertMailboxResult {
  accountEmail: string;
  labelName: string;
  listed: number;
  scanned: number;
  inserted: number;
}

export interface JobAlertHarvestResult {
  ok: boolean;
  configured: boolean;
  labelName: string | null;
  labelId: string | null;
  accountEmail: string | null;
  listed: number;
  unseen: number;
  scanned: number;
  inserted: number;
  duplicates: number;
  skipped: number;
  lookbackDays: number;
  mailboxes: JobAlertMailboxResult[];
  error?: string;
}

type ExistingOpp = {
  id: string;
  job_url: string | null;
  fingerprint: string;
  parser: string | null;
  received_at: string;
  deleted_at: string | null;
};

function hasConfig(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

function wantedLabelName(): string | undefined {
  const raw = process.env.GMAIL_JOB_ALERTS_LABEL?.trim();
  return raw || undefined;
}

function parseSender(from: string | undefined): { email: string; name: string } {
  if (!from) return { email: "", name: "" };
  const m = from.match(/^(.*?)<([^>]+)>$/);
  if (m) {
    return {
      name: m[1].trim().replace(/^"|"$/g, ""),
      email: m[2].trim().toLowerCase(),
    };
  }
  return { email: from.trim().toLowerCase(), name: "" };
}

function normKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function companyFromTitle(title: string): string | null {
  const m = title.match(
    /\s+(?:@|at|—|–|-)\s+([^|(\[]+?)(?:\s+[—–-]\s+|\s+\(|\s+$|$)/i
  );
  const raw = m?.[1]?.trim();
  if (!raw || raw.length < 2 || raw.length > 80) return null;
  if (/^\$|\d{3}/.test(raw)) return null;
  return raw.replace(/\s+/g, " ");
}

function cleanSubject(subject: string): string {
  return subject
    .replace(/^\s*(fwd|fw|re)\s*:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function fingerprint(
  jobUrl: string | null,
  threadId: string,
  title: string,
  company: string | null
): string {
  return opportunityFingerprint(jobUrl, threadId, title, company);
}

function scoreLabel(name: string, wanted?: string): number {
  const n = name.toLowerCase().trim();
  const leaf = n.split("/").pop() ?? n;
  if (wanted) {
    const w = wanted.toLowerCase().trim();
    if (n === w || leaf === w) return 100;
    if (n.includes(w) || leaf.includes(w) || w.includes(leaf)) return 80;
  }
  if (/job[\s/_-]*alerts?/.test(n) || /job[\s/_-]*alerts?/.test(leaf)) return 70;
  return 0;
}

function pickJobAlertsLabel(
  labels: GmailLabel[],
  wanted?: string
): GmailLabel | null {
  let best: { label: GmailLabel; score: number } | null = null;
  for (const label of labels) {
    if (!label.id || !label.name) continue;
    if (label.type === "system") continue;
    const score = scoreLabel(label.name, wanted);
    if (score <= 0) continue;
    if (!best || score > best.score) best = { label, score };
  }
  return best?.label ?? null;
}

function emptyResult(
  configured: boolean,
  extra?: Partial<JobAlertHarvestResult>
): JobAlertHarvestResult {
  return {
    ok: false,
    configured,
    labelName: null,
    labelId: null,
    accountEmail: null,
    listed: 0,
    unseen: 0,
    scanned: 0,
    inserted: 0,
    duplicates: 0,
    skipped: 0,
    lookbackDays: LOOKBACK_DAYS,
    mailboxes: [],
    ...extra,
  };
}

async function persistState(row: {
  label_name: string | null;
  label_id: string | null;
  account_email: string | null;
  last_result: JobAlertHarvestResult;
  error: string | null;
}): Promise<void> {
  if (!hasConfig()) return;
  const sb = createServiceRoleClient();
  await sb.from("job_alert_harvest_state").upsert({
    id: STATE_ID,
    label_name: row.label_name,
    label_id: row.label_id,
    account_email: row.account_email,
    last_run_at: new Date().toISOString(),
    last_result: row.last_result,
    error: row.error,
  });
}

export async function getJobAlertHarvestState(): Promise<{
  labelName: string | null;
  accountEmail: string | null;
  lastRunAt: string | null;
  lastResult: JobAlertHarvestResult | null;
  error: string | null;
}> {
  const empty = {
    labelName: null,
    accountEmail: null,
    lastRunAt: null,
    lastResult: null,
    error: null as string | null,
  };
  if (!hasConfig()) return empty;
  try {
    const sb = createServiceRoleClient();
    const { data, error } = await sb
      .from("job_alert_harvest_state")
      .select("label_name,account_email,last_run_at,last_result,error")
      .eq("id", STATE_ID)
      .maybeSingle();
    if (error || !data) return empty;
    return {
      labelName: (data.label_name as string | null) ?? null,
      accountEmail: (data.account_email as string | null) ?? null,
      lastRunAt: (data.last_run_at as string | null) ?? null,
      lastResult: (data.last_result as JobAlertHarvestResult | null) ?? null,
      error: (data.error as string | null) ?? null,
    };
  } catch {
    return empty;
  }
}

function listingsFromMessage(msg: GmailThreadMessage): {
  drafts: ListingDraft[];
  sourceCards: number;
  parser: "linkedin" | "google" | "fallback";
} {
  const sourceCards = parseSourceCards({
    from: msg.from,
    plaintextBody: msg.plaintextBody,
    htmlBody: msg.htmlBody,
  });
  if (sourceCards.length) {
    return {
      drafts: dedupeListingDrafts(
        sourceCards.map((card) => ({
          title: card.title.slice(0, 180),
          company: card.company,
          location: card.location,
          compensation: card.compensation,
          jobUrl: sanitizeJobListingUrl(card.url),
          parser: card.parser,
        }))
      ),
      sourceCards: sourceCards.length,
      parser: sourceCards[0]!.parser,
    };
  }

  const cards = extractJobCards(msg.htmlBody, msg.plaintextBody, msg.snippet);
  const subject = cleanJobAlertTitle(cleanSubject(msg.subject ?? ""));
  const subjectComp = extractCompensation(subject);
  const hiringCompany = peelHiringPhrase(cleanSubject(msg.subject ?? "")).company;

  const drafts = dedupeListingDrafts(
    cards.length
      ? cards.map((c) => {
          const cardTitle = c.title ? cleanJobAlertTitle(c.title) : null;
          const rawTitle = (cardTitle || subject || "Job listing").slice(0, 180);
          const normalized = normalizeOpportunityFields(
            rawTitle,
            companyFromTitle(rawTitle) ??
              (subject ? companyFromTitle(subject) : null) ??
              hiringCompany,
            c.compensation ?? subjectComp
          );
          return {
            title: normalized.title.slice(0, 180),
            jobUrl: sanitizeJobListingUrl(c.url),
            compensation: normalized.compensation,
            company: normalized.company ?? hiringCompany,
            location: null,
            parser: null,
          };
        })
      : [
          (() => {
            const rawTitle = subject || "Job alert";
            const normalized = normalizeOpportunityFields(
              rawTitle,
              companyFromTitle(rawTitle) ?? hiringCompany,
              subjectComp ??
                extractCompensation(msg.plaintextBody ?? msg.snippet ?? "")
            );
            return {
              title: normalized.title.slice(0, 180),
              jobUrl: sanitizeJobListingUrl(
                pickJobListingUrl(msg.htmlBody, msg.plaintextBody, msg.snippet)
              ),
              compensation: normalized.compensation,
              company: normalized.company ?? hiringCompany,
              location: null,
              parser: null,
            };
          })(),
        ]
  );
  return { drafts, sourceCards: 0, parser: "fallback" };
}

async function listFolderMessages(
  labelId: string,
  accessToken: string
): Promise<{ listed: { id: string; threadId: string }[]; lookbackDays: number }> {
  const recent = await listGmailMessages({
    labelIds: [labelId],
    query: `newer_than:${LOOKBACK_DAYS}d`,
    max: MAX_LIST,
    accessToken,
  });
  if (recent.length > 0) {
    return { listed: recent, lookbackDays: LOOKBACK_DAYS };
  }
  const wider = await listGmailMessages({
    labelIds: [labelId],
    query: `newer_than:${FALLBACK_LOOKBACK_DAYS}d`,
    max: MAX_LIST,
    accessToken,
  });
  return { listed: wider, lookbackDays: FALLBACK_LOOKBACK_DAYS };
}

async function loadExistingOpportunities(
  sb: ReturnType<typeof createServiceRoleClient>,
  drafts: { jobUrl: string | null; fingerprint: string }[]
): Promise<ExistingOpp[]> {
  const urls = [...new Set(drafts.map((d) => d.jobUrl).filter(Boolean))] as string[];
  const fps = [...new Set(drafts.map((d) => d.fingerprint))];
  const rows: ExistingOpp[] = [];
  const select =
    "id,job_url,fingerprint,parser,received_at,deleted_at";

  if (urls.length) {
    const { data } = await sb
      .from("job_opportunities")
      .select(select)
      .in("job_url", urls);
    for (const row of data ?? []) rows.push(row as ExistingOpp);
  }
  if (fps.length) {
    const { data } = await sb
      .from("job_opportunities")
      .select(select)
      .in("fingerprint", fps);
    for (const row of data ?? []) {
      if (!rows.some((r) => r.id === row.id)) rows.push(row as ExistingOpp);
    }
  }
  return rows;
}

function laterIso(a: string, b: string): string {
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

export async function harvestJobAlertsFromGmail(
  runId?: string | null
): Promise<JobAlertHarvestResult> {
  if (!hasConfig()) {
    return emptyResult(false, { error: "Supabase is not configured." });
  }

  const tokens = await listGoogleAccessTokens();
  if (!tokens.length) {
    const result = emptyResult(false, { error: "Connect Gmail in Settings first." });
    await persistState({
      label_name: null,
      label_id: null,
      account_email: null,
      last_result: result,
      error: result.error ?? null,
    });
    return result;
  }

  const ordered: GoogleAccessToken[] = [
    ...tokens.filter((t) => t.provider === GOOGLE_GMAIL),
    ...tokens.filter((t) => t.provider !== GOOGLE_GMAIL),
  ];

  const wanted = wantedLabelName();
  const targets: { mailbox: GoogleAccessToken; label: GmailLabel }[] = [];
  for (const token of ordered) {
    const labels = await listGmailLabels(token.token);
    const hit = pickJobAlertsLabel(labels, wanted);
    if (hit) targets.push({ mailbox: token, label: hit });
  }

  if (targets.length === 0) {
    const hint = wanted
      ? `No Gmail folder named “${wanted}”. Set GMAIL_JOB_ALERTS_LABEL to the exact folder name.`
      : "No Gmail folder matching “Job Alerts”. Set GMAIL_JOB_ALERTS_LABEL to the exact folder name.";
    const result = emptyResult(true, { error: hint });
    await persistState({
      label_name: wanted ?? null,
      label_id: null,
      account_email: ordered[0]?.accountEmail ?? null,
      last_result: result,
      error: hint,
    });
    await appendSyncLog(
      "job-alerts",
      {
        ok: false,
        error: hint,
        inserted: 0,
        skipped: 0,
      },
      runId
    );
    return result;
  }

  const sb = createServiceRoleClient();
  let inserted = 0;
  let duplicates = 0;
  let skipped = 0;
  let listedTotal = 0;
  let unseenTotal = 0;
  let scannedTotal = 0;
  let lookbackDays = LOOKBACK_DAYS;
  let richestListed = -1;
  const mailboxes: JobAlertMailboxResult[] = [];
  const primary = targets[0]!;

  for (const { mailbox, label } of targets) {
    const { listed, lookbackDays: usedLookback } = await listFolderMessages(
      label.id,
      mailbox.token
    );
    if (listed.length > richestListed) {
      richestListed = listed.length;
      lookbackDays = usedLookback;
    }
    listedTotal += listed.length;

    const ids = listed.map((m) => m.id);
    const seen = new Set<string>();
    for (let i = 0; i < ids.length; i += SEEN_ID_CHUNK) {
      const chunk = ids.slice(i, i + SEEN_ID_CHUNK);
      if (!chunk.length) continue;
      const { data: seenRows } = await sb
        .from("job_alert_seen_messages")
        .select("message_id")
        .in("message_id", chunk);
      for (const row of seenRows ?? []) {
        if (row.message_id) seen.add(row.message_id as string);
      }
    }

    const remainingBudget = Math.max(0, MAX_FETCH_PER_RUN - scannedTotal);
    const unseen = listed.filter((m) => !seen.has(m.id)).slice(0, remainingBudget);
    unseenTotal += listed.length - seen.size;
    const messages = await getGmailMessagesFull(
      unseen.map((m) => m.id),
      mailbox.token
    );
    scannedTotal += messages.length;

    const seenRows: {
      message_id: string;
      thread_id: string;
      account_email: string;
      received_at: string | null;
      listings_found: number;
      parse_note: string;
    }[] = [];
    let mailboxInserted = 0;

    for (const msg of messages) {
      const receivedAt = msg.internalDate
        ? new Date(msg.internalDate).toISOString()
        : msg.date
          ? new Date(msg.date).toISOString()
          : new Date().toISOString();
      const sender = parseSender(msg.from);
      const {
        drafts: listings,
        sourceCards,
        parser: sourceParser,
      } = listingsFromMessage(msg);
      const parseNote = `sender=${sender.email} html=${(msg.htmlBody ?? "").length} text=${(msg.plaintextBody ?? "").length} cards=${sourceCards} parser=${sourceParser}`;
      let found = 0;

      const draftRows = listings
        .map((listing) => {
          const titleKey = normKey(listing.title);
          if (!titleKey) return null;
          return {
            listing,
            fingerprint: fingerprint(
              listing.jobUrl,
              msg.threadId,
              listing.title,
              listing.company
            ),
          };
        })
        .filter(Boolean) as {
        listing: ListingDraft;
        fingerprint: string;
      }[];

      skipped += listings.length - draftRows.length;

      const existing = await loadExistingOpportunities(
        sb,
        draftRows.map((d) => ({
          jobUrl: d.listing.jobUrl,
          fingerprint: d.fingerprint,
        }))
      );
      const byUrl = new Map<string, ExistingOpp>();
      const byFp = new Map<string, ExistingOpp>();
      for (const row of existing) {
        if (row.job_url) byUrl.set(row.job_url, row);
        byFp.set(row.fingerprint, row);
      }

      const nowIso = new Date().toISOString();
      const gmailUrl = sanitizeGmailThreadUrl(
        null,
        msg.threadId,
        mailbox.accountEmail
      );

      for (const { listing, fingerprint: fp } of draftRows) {
        const match =
          (listing.jobUrl ? byUrl.get(listing.jobUrl) : undefined) ??
          byFp.get(fp);

        if (match?.deleted_at) {
          skipped += 1;
          continue;
        }

        if (match) {
          const keepParsed = Boolean(match.parser) && !listing.parser;
          const patch: Record<string, unknown> = {
            last_seen_at: nowIso,
            received_at: laterIso(match.received_at, receivedAt),
            gmail_thread_id: msg.threadId,
            gmail_message_id: msg.id,
            gmail_url: gmailUrl,
            subject: msg.subject ?? null,
            snippet: (msg.snippet ?? "").slice(0, 280) || null,
            from_email: sender.email || null,
            from_name: sender.name || null,
            account_email: mailbox.accountEmail,
            source_label: label.name,
          };
          if (!keepParsed) {
            patch.title = listing.title;
            patch.parser = listing.parser;
            if (listing.company != null) patch.company = listing.company;
            if (listing.location != null) patch.location = listing.location;
          }
          if (listing.compensation != null) {
            patch.compensation = listing.compensation;
          }
          if (listing.jobUrl != null) patch.job_url = listing.jobUrl;

          const { error } = await sb
            .from("job_opportunities")
            .update(patch)
            .eq("id", match.id);
          if (error) {
            console.warn("[job-alert-harvest] update failed:", error.message);
            skipped += 1;
            continue;
          }
          found += 1;
          duplicates += 1;
          continue;
        }

        const { error } = await sb.from("job_opportunities").insert({
          fingerprint: fp,
          gmail_thread_id: msg.threadId,
          gmail_message_id: msg.id,
          account_email: mailbox.accountEmail,
          source_label: label.name,
          from_email: sender.email || null,
          from_name: sender.name || null,
          subject: msg.subject ?? null,
          title: listing.title,
          company: listing.company,
          location: listing.location,
          parser: listing.parser,
          compensation: listing.compensation,
          job_url: listing.jobUrl,
          gmail_url: gmailUrl,
          snippet: (msg.snippet ?? "").slice(0, 280) || null,
          received_at: receivedAt,
          last_seen_at: nowIso,
          status: "new",
        });

        if (error) {
          if (error.code === "23505") {
            skipped += 1;
            continue;
          }
          console.warn("[job-alert-harvest] insert failed:", error.message);
          skipped += 1;
          continue;
        }
        found += 1;
        inserted += 1;
        mailboxInserted += 1;
      }

      seenRows.push({
        message_id: msg.id,
        thread_id: msg.threadId,
        account_email: mailbox.accountEmail,
        received_at: receivedAt,
        listings_found: found,
        parse_note: parseNote,
      });
    }

    if (seenRows.length) {
      await sb.from("job_alert_seen_messages").upsert(seenRows, {
        onConflict: "message_id",
      });
    }

    mailboxes.push({
      accountEmail: mailbox.accountEmail,
      labelName: label.name,
      listed: listed.length,
      scanned: messages.length,
      inserted: mailboxInserted,
    });
  }

  const richest = [...mailboxes].sort((a, b) => b.listed - a.listed)[0] ?? null;
  const result: JobAlertHarvestResult = {
    ok: true,
    configured: true,
    labelName: richest?.labelName ?? primary.label.name,
    labelId: primary.label.id,
    accountEmail: richest?.accountEmail ?? primary.mailbox.accountEmail,
    listed: listedTotal,
    unseen: unseenTotal,
    scanned: scannedTotal,
    inserted,
    duplicates,
    skipped,
    lookbackDays,
    mailboxes,
  };

  await persistState({
    label_name: result.labelName,
    label_id: result.labelId,
    account_email: result.accountEmail,
    last_result: result,
    error: null,
  });
  await appendSyncLog(
    "job-alerts",
    {
      ok: true,
      inserted,
      duplicates,
      skipped,
      scanned: scannedTotal,
      listed: listedTotal,
      label: result.labelName,
      account: result.accountEmail,
      mailboxes,
    },
    runId
  );
  return result;
}
