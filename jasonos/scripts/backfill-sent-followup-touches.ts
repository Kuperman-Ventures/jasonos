/**
 * One-off: create contact_touches (and advance cadence) for people already
 * staged in sent_email_followups whose Gmail outreach sync never logged a touch.
 *
 * From jasonos/:
 *   npx tsx --env-file=.env.production.local scripts/backfill-sent-followup-touches.ts
 *   npx tsx --env-file=.env.production.local scripts/backfill-sent-followup-touches.ts --days=3
 *
 * Self-contained (no `server-only` imports) so it can run as a plain Node script.
 */

import { createClient } from "@supabase/supabase-js";
import { createContactLookup } from "../lib/outreach/contact-lookup";
import {
  buildTouchesFromSentMailHits,
  mergeSentMailHits,
  sentFollowupRecordToHit,
} from "../lib/outreach/sent-followup-touches";
import { recipientsIncludeContact } from "../lib/outreach/sent-followups";
import type { ContactTouchInput } from "../lib/outreach/touch-capture";
import { CADENCE_DAYS, type CadenceInterval } from "../lib/outreach/types";
import { etYmd } from "../lib/dates";

function daysArg(): number {
  const raw = process.argv.find((a) => a.startsWith("--days="));
  if (!raw) return 3;
  const n = Number(raw.slice("--days=".length));
  return Number.isFinite(n) && n > 0 && n <= 90 ? Math.floor(n) : 3;
}

function asRecipients(value: unknown): { name: string | null; email: string }[] {
  if (!Array.isArray(value)) return [];
  const out: { name: string | null; email: string }[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const email = (item as { email?: unknown }).email;
    const name = (item as { name?: unknown }).name;
    if (typeof email !== "string" || !email.includes("@")) continue;
    out.push({
      email,
      name: typeof name === "string" && name.trim() ? name : null,
    });
  }
  return out;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

async function insertTouches(
  client: ReturnType<typeof createClient>,
  touches: ContactTouchInput[]
): Promise<{
  inserted: number;
  duplicates: number;
  cadenceUpdates: number;
  errors: string[];
}> {
  const result = {
    inserted: 0,
    duplicates: 0,
    cadenceUpdates: 0,
    errors: [] as string[],
  };
  if (!touches.length) return result;

  const withDedup = touches.filter((t) => t.external_id);
  const sources = [
    ...new Set(withDedup.map((t) => t.source).filter(Boolean)),
  ] as string[];
  const externalIds = [
    ...new Set(
      withDedup
        .map((t) => t.external_id)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const existingKeys = new Set<string>();
  for (let i = 0; i < externalIds.length; i += 40) {
    const chunk = externalIds.slice(i, i + 40);
    const { data, error } = await client
      .from("contact_touches")
      .select("source, external_id")
      .in("source", sources)
      .in("external_id", chunk);
    if (error) {
      result.errors.push(`precheck: ${error.message}`);
      return result;
    }
    const rows = (data ?? []) as Array<{
      source: string | null;
      external_id: string | null;
    }>;
    for (const row of rows) {
      if (!row.source || !row.external_id) continue;
      existingKeys.add(`${row.source}::${row.external_id}`);
    }
  }

  const fresh = withDedup.filter(
    (t) => !existingKeys.has(`${t.source}::${t.external_id}`)
  );
  result.duplicates = withDedup.length - fresh.length;
  if (!fresh.length) return result;

  const { data, error } = await client
    .from("contact_touches")
    .insert(fresh)
    .select("id, contact_id, channel, direction, touched_at");
  if (error) {
    result.errors.push(`insert: ${error.message}`);
    return result;
  }
  result.inserted = data?.length ?? 0;

  const latestByContact = new Map<string, string>();
  for (const t of fresh) {
    const prev = latestByContact.get(t.contact_id);
    if (!prev || prev < t.touched_at) latestByContact.set(t.contact_id, t.touched_at);
  }
  const contactIds = [...latestByContact.keys()];
  const { data: contactData, error: contactErr } = await client
    .from("contacts")
    .select(
      "id, cadence_interval, last_touch_date, cadence_stage, next_touch_is_manual"
    )
    .in("id", contactIds);
  if (contactErr) {
    result.errors.push(`read contacts: ${contactErr.message}`);
    return result;
  }

  const contactRows = (contactData ?? []) as Array<{
    id: string;
    cadence_interval: string | null;
    last_touch_date: string | null;
    cadence_stage: string | null;
    next_touch_is_manual: boolean | null;
  }>;

  for (const row of contactRows) {
    const newest = latestByContact.get(row.id);
    if (!newest) continue;
    const newestDate = etYmd(newest);
    const existingLast = row.last_touch_date;
    if (existingLast && existingLast >= newestDate) continue;

    const cadence = (row.cadence_interval as CadenceInterval | null) ?? "none";
    const latestTouch = fresh
      .filter((t) => t.contact_id === row.id)
      .reduce<ContactTouchInput | null>((acc, cur) => {
        if (!acc || acc.touched_at < cur.touched_at) return cur;
        return acc;
      }, null);

    const updatePayload: Record<string, unknown> = {
      last_touch_date: newestDate,
      last_touch_channel: latestTouch?.channel ?? null,
      next_touch_is_manual: false,
      cadence_stage: row.cadence_stage ?? "initial",
    };
    if (cadence !== "none") {
      const anchor = new Date(`${newestDate}T00:00:00`);
      anchor.setDate(anchor.getDate() + CADENCE_DAYS[cadence]);
      updatePayload.next_touch_date = anchor.toISOString().split("T")[0];
    } else {
      updatePayload.next_touch_date = null;
    }

    const { error: updErr } = await client
      .from("contacts")
      .update(updatePayload)
      .eq("id", row.id);
    if (updErr) result.errors.push(`advance ${row.id}: ${updErr.message}`);
    else result.cadenceUpdates += 1;
  }

  return result;
}

async function main() {
  const url = requireEnv("NEXT_PUBLIC_SUPABASE_URL");
  const key = requireEnv("SUPABASE_SERVICE_ROLE_KEY");
  const client = createClient(url, key, {
    db: { schema: "jasonos" },
    auth: { persistSession: false },
  });

  const daysBack = daysArg();
  const sinceIso = new Date(
    Date.now() - daysBack * 24 * 60 * 60 * 1000
  ).toISOString();

  const { data: contacts, error: contactErr } = await client
    .from("contacts")
    .select("id,name,emails,phone,company_id");
  if (contactErr) throw new Error(contactErr.message);
  const lookup = createContactLookup(
    (contacts ?? []).map((row) => ({
      id: row.id as string,
      name: row.name as string,
      emails: (row.emails as string[] | null) ?? [],
      phone: (row.phone as string | null) ?? null,
      company: null,
    }))
  );
  const isContactEmail = (email: string) => Boolean(lookup.resolveEmail(email));

  const { data, error } = await client
    .from("sent_email_followups")
    .select(
      "account_email, gmail_thread_id, gmail_message_id, subject, recipients, to_line, sent_at, snippet, thread_url"
    )
    .gte("sent_at", sinceIso)
    .order("sent_at", { ascending: false });
  if (error) throw new Error(error.message);

  const hits = mergeSentMailHits(
    (data ?? []).map((row) =>
      sentFollowupRecordToHit({
        account_email: row.account_email as string,
        gmail_thread_id: row.gmail_thread_id as string,
        gmail_message_id: row.gmail_message_id as string,
        subject: (row.subject as string | null) ?? null,
        recipients: asRecipients(row.recipients),
        to_line: (row.to_line as string | null) ?? null,
        sent_at: row.sent_at as string,
        snippet: (row.snippet as string | null) ?? null,
        thread_url: (row.thread_url as string | null) ?? null,
      })
    )
  ).filter((hit) => recipientsIncludeContact(hit.recipients, isContactEmail));

  const touches = buildTouchesFromSentMailHits(hits, (email) => {
    const contact = lookup.resolveEmail(email);
    return contact ? { id: contact.id } : undefined;
  });

  console.log(
    JSON.stringify(
      {
        daysBack,
        sinceIso,
        followups: data?.length ?? 0,
        matchedHits: hits.length,
        touchCandidates: touches.length,
      },
      null,
      2
    )
  );

  const result = await insertTouches(client, touches);
  console.log(JSON.stringify(result, null, 2));
  if (result.errors.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
