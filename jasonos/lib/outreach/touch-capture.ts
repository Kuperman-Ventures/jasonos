// Shared helpers for capturing touches into jasonos.contact_touches.
// Used by the Gmail / Calendar / HubSpot sync flows AND by logContactTouch
// for manual entries. Auto-advances the contact's last_touch_date /
// next_touch_date based on cadence_interval so every captured touch closes
// the loop with the cadence system.

import "server-only";
import {
  createPublicServiceRoleClient,
  createServiceRoleClient,
} from "@/lib/supabase/server";
import {
  getGmailMessageLabels,
  listGmailDraftMessageIds,
} from "@/lib/integrations/gmail";
import {
  gmailTouchExternalIdMatches,
  gmailTouchMailboxKind,
  parseGmailTouchMessageId,
  shouldCountGmailMessageForTouch,
} from "@/lib/integrations/gmail-labels";
import {
  GOOGLE_ADVISORS,
  GOOGLE_GMAIL,
  listGoogleAccessTokens,
  type GoogleAccessToken,
} from "@/lib/integrations/google-tokens";
import {
  outlookTouchExternalId,
  outlookTouchExternalIdMatches,
} from "@/lib/integrations/outlook-mail";
import { etYmd } from "@/lib/dates";
import {
  CADENCE_DAYS,
  advanceCadenceStage,
  type CadenceInterval,
  type CadenceStage,
  type TouchObjective,
} from "@/lib/outreach/types";
import { appendSyncLog } from "@/lib/outreach/sync-log";
import { applyFirstContactFromTouches } from "@/lib/people/tracking";

export type TouchChannel =
  | "email"
  | "calendar"
  | "linkedin"
  | "phone"
  | "call"
  | "video"
  | "in_person"
  | "coffee_chat"
  | "text"
  | "thank_you_note"
  | "value_sharing"
  | "other";

export type TouchDirection = "outbound" | "inbound";

export type TouchSource =
  | "gmail"
  | "gcal"
  | "hubspot"
  | "manual"
  | "rr_legacy"
  | "beeper"
  | "outlook";

export interface ContactTouchInput {
  contact_id: string;
  channel: TouchChannel;
  direction: TouchDirection;
  touched_at: string; // ISO timestamp
  source: TouchSource;
  external_id?: string | null;
  brief?: string | null;
  subject?: string | null;
  thread_url?: string | null;
  /**
   * Phase 5A: did this touch achieve its goal? Drives cadence_stage progression.
   * - "yes"     → advance cadence_stage one step
   * - "no"      → hold at current stage (default when not provided for sync)
   * - "neutral" → hold at current stage (casual check-in)
   */
  objective_achieved?: TouchObjective | null;
  /** Free-form post-touch note (what happened). */
  outcome?: string | null;
}

export interface InsertTouchesResult {
  inserted: number;
  duplicates: number;
  /** Map of contact_id → latest outbound touched_at we wrote for them. */
  cadenceUpdates: number;
  errors: string[];
}

/**
 * Insert a batch of touches into jasonos.contact_touches, dedupe on
 * (source, external_id), and auto-advance each touched contact's
 * last_touch_date + next_touch_date when a cadence_interval is set.
 *
 * Returns counts so callers can report sync results.
 */
export async function insertContactTouches(
  touches: ContactTouchInput[]
): Promise<InsertTouchesResult> {
  const client = createServiceRoleClient();
  const result: InsertTouchesResult = {
    inserted: 0,
    duplicates: 0,
    cadenceUpdates: 0,
    errors: [],
  };
  if (!touches.length) return result;

  // ---- Step 1: insert into contact_touches (dedup on source, external_id)
  // We split rows in two batches: rows with an external_id (need dedup) and
  // rows without (always insert; manual entries get a fresh row each time).
  //
  // Why not .upsert({ onConflict: "source,external_id" })? The unique index
  // `uniq_contact_touches_source_external_id` (see 0014_contact_touches.sql)
  // is *partial* — it only applies WHERE source IS NOT NULL AND external_id
  // IS NOT NULL. Postgres won't infer a partial unique index for ON CONFLICT
  // unless the same WHERE predicate is restated, and the Supabase client API
  // has no way to pass that predicate. Result: the upsert fails at runtime
  // with "no unique or exclusion constraint matching the ON CONFLICT
  // specification". We mirror the NOT EXISTS pre-check pattern used in the
  // 0014 backfill instead. The partial unique index stays as defense-in-depth
  // against two sync workers racing past the pre-check.

  const withDedup = touches.filter((t) => t.external_id);
  const noDedup = touches.filter((t) => !t.external_id);
  const written: Array<{ contact_id: string; channel: string | null; direction: string | null; touched_at: string }> = [];
  const insertedColumns = "id, contact_id, channel, direction, touched_at";

  if (withDedup.length) {
    const sources = Array.from(
      new Set(
        withDedup
          .map((t) => t.source)
          .filter((s): s is TouchSource => Boolean(s))
      )
    );
    const externalIds = Array.from(
      new Set(
        withDedup
          .map((t) => t.external_id)
          .filter((id): id is string => Boolean(id))
      )
    );

    // Pre-check: which (source, external_id) tuples already exist? The .in()
    // pair may match a small cross-product superset; we filter precisely in
    // JS below using a Set of `${source}::${external_id}` keys.
    // Chunk ids — Outlook Graph message ids are huge and a single .in() can
    // blow the PostgREST URL (400 Bad Request).
    const existingKeys = new Set<string>();
    const PRECHECK_CHUNK = 40;
    let precheckFailed = false;
    for (let i = 0; i < externalIds.length; i += PRECHECK_CHUNK) {
      const chunk = externalIds.slice(i, i + PRECHECK_CHUNK);
      const { data: existingRows, error: preErr } = await client
        .from("contact_touches")
        .select("source, external_id")
        .in("source", sources)
        .in("external_id", chunk);

      if (preErr) {
        result.errors.push(`pre-check: ${preErr.message}`);
        precheckFailed = true;
        break;
      }
      for (const row of existingRows ?? []) {
        const src = row.source as string | null;
        const ext = row.external_id as string | null;
        if (src && ext) existingKeys.add(`${src}::${ext}`);
      }
    }

    if (!precheckFailed) {
      const newRows = withDedup.filter(
        (t) => !existingKeys.has(`${t.source}::${t.external_id}`)
      );
      result.duplicates += withDedup.length - newRows.length;

      if (newRows.length) {
        const { data, error } = await client
          .from("contact_touches")
          .insert(newRows)
          .select(insertedColumns);
        if (error) {
          result.errors.push(`insert(dedup): ${error.message}`);
        } else {
          result.inserted += data?.length ?? 0;
          written.push(...((data ?? []) as typeof written));
        }
      }
    }
  }

  if (noDedup.length) {
    const { data, error } = await client
      .from("contact_touches")
      .insert(noDedup)
      .select(insertedColumns);
    if (error) {
      result.errors.push(`insert(no-dedup): ${error.message}`);
    } else {
      result.inserted += data?.length ?? 0;
      written.push(...((data ?? []) as typeof written));
    }
  }

  if (!result.inserted) return result;

  await applyFirstContactFromTouches(client, written).catch((err) => {
    console.error("[touches.firstContact]", err);
  });
  const { noteSentTouches } = await import("@/lib/apollo-watch");
  await noteSentTouches(written).catch((err) => {
    console.error("[apollo-watch]", err instanceof Error ? err.message : String(err));
  });

  // ---- Step 2: figure out which contacts had a NEW touch (latest per
  // contact) so we advance their cadence.
  // We rely on the inserted rows; for duplicates we don't re-advance.

  // Build map: contact_id -> latest touched_at among rows we just inserted
  const latestByContact = new Map<string, string>();
  for (const t of touches) {
    const prev = latestByContact.get(t.contact_id);
    if (!prev || prev < t.touched_at) {
      latestByContact.set(t.contact_id, t.touched_at);
    }
  }

  // ---- Step 3: pull current cadence_interval per contact, then update
  // last_touch_date / last_touch_channel / next_touch_date in one update
  // statement per contact (small batches usually, <10 contacts).

  const contactIds = Array.from(latestByContact.keys());
  if (!contactIds.length) return result;

  let contactRows: Array<Record<string, unknown>> | null = null;
  {
    const read = await client
      .from("contacts")
      .select(
        "id, cadence_interval, last_touch_date, cadence_stage, next_touch_is_manual"
      )
      .in("id", contactIds);
    if (read.error && /next_touch_is_manual/i.test(read.error.message)) {
      const fallback = await client
        .from("contacts")
        .select("id, cadence_interval, last_touch_date, cadence_stage")
        .in("id", contactIds);
      if (fallback.error) {
        result.errors.push(`read contacts: ${fallback.error.message}`);
        return result;
      }
      contactRows = (fallback.data as Array<Record<string, unknown>>) ?? [];
    } else if (read.error) {
      result.errors.push(`read contacts: ${read.error.message}`);
      return result;
    } else {
      contactRows = (read.data as Array<Record<string, unknown>>) ?? [];
    }
  }

  await Promise.all(
    (contactRows ?? []).map(async (row) => {
      const newest = latestByContact.get(row.id as string);
      if (!newest) return;
      // Stamp the touch's Eastern calendar day (not UTC) so a late-evening ET
      // touch doesn't record as the next day.
      const newestDate = etYmd(newest);
      const existingLast = (row.last_touch_date as string | null) ?? null;
      // Only advance if this touch is newer than what's already stamped.
      if (existingLast && existingLast >= newestDate) return;

      const cadence =
        (row.cadence_interval as CadenceInterval | null) ?? "none";

      // Pick the latest touch input we wrote for this contact so we can
      // pull its channel + objective_achieved.
      const latestTouch = touches
        .filter((t) => t.contact_id === row.id)
        .reduce<ContactTouchInput | null>((acc, cur) => {
          if (!acc || acc.touched_at < cur.touched_at) return cur;
          return acc;
        }, null);

      const updatePayload: Record<string, unknown> = {
        last_touch_date: newestDate,
        last_touch_channel: latestTouch?.channel ?? null,
        // A new logged touch consumes any prior manual next-touch override;
        // cadence (or none) drives the next date from here.
        next_touch_is_manual: false,
      };

      if (cadence !== "none") {
        const anchor = new Date(`${newestDate}T00:00:00`);
        anchor.setDate(anchor.getDate() + CADENCE_DAYS[cadence]);
        updatePayload.next_touch_date = anchor.toISOString().split("T")[0];
      } else {
        // No rhythm scheduled — clear any leftover next-touch so they land in
        // "needs scheduling" instead of staying falsely overdue after a log.
        updatePayload.next_touch_date = null;
      }

      // Cadence stage progression. Three rules:
      //   1. If contact has no stage yet AND we just logged a touch → stamp 'initial'.
      //   2. If this touch is objective_achieved = 'yes' → advance one step.
      //   3. Otherwise leave the stage alone.
      const currentStage =
        (row.cadence_stage as CadenceStage | null) ?? null;
      const objective = latestTouch?.objective_achieved ?? null;

      if (objective === "yes") {
        updatePayload.cadence_stage = advanceCadenceStage(currentStage);
      } else if (!currentStage) {
        updatePayload.cadence_stage = "initial";
      }

      let { error: updErr } = await client
        .from("contacts")
        .update(updatePayload)
        .eq("id", row.id);
      if (updErr && /next_touch_is_manual/i.test(updErr.message)) {
        const { next_touch_is_manual: _drop, ...legacyPayload } = updatePayload;
        ({ error: updErr } = await client
          .from("contacts")
          .update(legacyPayload)
          .eq("id", row.id));
      }

      if (updErr) {
        result.errors.push(`advance ${row.id}: ${updErr.message}`);
      } else {
        result.cadenceUpdates += 1;
      }
    })
  );

  return result;
}

/**
 * Re-stamp last_touch / next_touch from the newest remaining engagement.
 * A manual next-touch date is left alone.
 */
export async function restampContactTouchState(contactId: string): Promise<void> {
  const sb = createServiceRoleClient();
  const { data: latest } = await sb
    .from("contact_touches")
    .select("touched_at,channel")
    .eq("contact_id", contactId)
    .order("touched_at", { ascending: false })
    .limit(1);

  let cadence: CadenceInterval = "none";
  let manual = false;
  const read = await sb
    .from("contacts")
    .select("cadence_interval,next_touch_is_manual")
    .eq("id", contactId)
    .maybeSingle();
  if (read.error && /next_touch_is_manual/i.test(read.error.message)) {
    const fb = await sb
      .from("contacts")
      .select("cadence_interval")
      .eq("id", contactId)
      .maybeSingle();
    cadence = (fb.data?.cadence_interval as CadenceInterval | null) ?? "none";
  } else {
    cadence = (read.data?.cadence_interval as CadenceInterval | null) ?? "none";
    manual = Boolean(read.data?.next_touch_is_manual);
  }

  const payload: Record<string, unknown> = {};
  if (!latest?.length) {
    payload.last_touch_date = null;
    payload.last_touch_channel = null;
    if (!manual) payload.next_touch_date = null;
  } else {
    const lastDate = etYmd(latest[0].touched_at as string);
    payload.last_touch_date = lastDate;
    payload.last_touch_channel = (latest[0].channel as string) ?? null;
    if (!manual) {
      if (cadence !== "none") {
        const anchor = new Date(`${lastDate}T00:00:00`);
        anchor.setDate(anchor.getDate() + CADENCE_DAYS[cadence]);
        payload.next_touch_date = anchor.toISOString().split("T")[0];
      } else {
        payload.next_touch_date = null;
      }
    }
  }

  const { error } = await sb.from("contacts").update(payload).eq("id", contactId);
  if (error) console.error("[touches.restamp]", error);
}

const PURGE_TTL_MS = 10 * 60 * 1000;
let purgedAt = 0;
let purgeInflight: Promise<number> | null = null;

/**
 * Drop stored Gmail touches whose messages are still drafts, then restamp
 * those contacts so a draft does not count as completed outreach.
 * Page loads share one result for a few minutes. Sync passes force.
 */
export async function purgeUnsentGmailTouches(opts?: {
  extraMessageIds?: string[];
  force?: boolean;
}): Promise<number> {
  const extra = (opts?.extraMessageIds ?? []).filter((id) =>
    /^[a-zA-Z0-9]+$/.test(id)
  );
  if (!opts?.force && extra.length === 0 && Date.now() - purgedAt < PURGE_TTL_MS) {
    return 0;
  }
  if (!opts?.force && extra.length === 0 && purgeInflight) return purgeInflight;

  const run = purgeUnsentGmailTouchesNow(extra).then((result) => {
    // A failed draft listing must not freeze the cache, or the next page
    // load would keep counting those drafts for the whole TTL.
    if (!extra.length && result.listed) purgedAt = Date.now();
    return result.removed;
  });
  if (!opts?.force && extra.length === 0) {
    purgeInflight = run.finally(() => {
      purgeInflight = null;
    });
    return purgeInflight;
  }
  return run;
}

/**
 * Drop Outlook engagements whose Graph message is still a draft. Saving a
 * draft is not a send, so Engaged Today should fall back to the last real
 * touch.
 */
export async function purgeUnsentOutlookTouches(
  draftMessageIds: string[]
): Promise<number> {
  const ids = [...new Set(draftMessageIds.map((id) => id.trim()).filter(Boolean))];
  if (!ids.length) return 0;

  const sb = createServiceRoleClient();
  const contactIds = new Set<string>();
  let removed = 0;

  for (let i = 0; i < ids.length; i += 8) {
    const chunk = ids.slice(i, i + 8);
    const or = chunk
      .map((id) => {
        const digest = outlookTouchExternalId(id);
        return `external_id.eq.${digest},external_id.like.${digest}::%`;
      })
      .join(",");
    const { data, error } = await sb
      .from("contact_touches")
      .select("id,contact_id,external_id")
      .eq("source", "outlook")
      .or(or);
    if (error) {
      console.error("[touches.purgeOutlookDrafts] read", error.message);
      continue;
    }
    const rows = (data ?? []).filter((row) =>
      chunk.some((id) =>
        outlookTouchExternalIdMatches(row.external_id as string | null, id)
      )
    );
    if (!rows.length) continue;
    const touchIds = rows.map((row) => row.id as string);
    const { error: delErr } = await sb
      .from("contact_touches")
      .delete()
      .in("id", touchIds);
    if (delErr) {
      console.error("[touches.purgeOutlookDrafts] delete", delErr.message);
      continue;
    }
    removed += touchIds.length;
    for (const row of rows) {
      if (row.contact_id) contactIds.add(row.contact_id as string);
    }
  }

  await Promise.all([...contactIds].map((id) => restampContactTouchState(id)));
  return removed;
}

async function purgeUnsentGmailTouchesNow(
  extraMessageIds: string[]
): Promise<{ removed: number; listed: boolean }> {
  const ids = new Set<string>();
  for (const id of extraMessageIds) {
    if (/^[a-zA-Z0-9]+$/.test(id)) ids.add(id);
  }
  let listed = true;
  let tokens: GoogleAccessToken[] = [];
  try {
    tokens = await listGoogleAccessTokens();
    for (const { token } of tokens) {
      try {
        const drafts = await listGmailDraftMessageIds(token);
        for (const id of drafts) {
          if (/^[a-zA-Z0-9]+$/.test(id)) ids.add(id);
        }
      } catch (err) {
        listed = false;
        console.error("[touches.purgeDrafts] gmail list failed", err);
      }
    }
  } catch (err) {
    listed = false;
    console.error("[touches.purgeDrafts] gmail list failed", err);
  }

  const sb = createServiceRoleClient();
  const contactIds = new Set<string>();
  let removed = 0;

  // Draft autosaves rotate message ids. An older touch can point at a
  // discarded draft that is no longer in drafts.list — re-check recent
  // outbound Gmail rows against live labels so Engaged Today drops them.
  if (tokens.length) {
    const verified = await collectUnsentRecentGmailTouchIds(sb, tokens);
    for (const id of verified) ids.add(id);
  }

  if (!ids.size) return { removed: 0, listed };

  const idList = [...ids];

  for (let i = 0; i < idList.length; i += 8) {
    const chunk = idList.slice(i, i + 8);
    const or = chunk
      .map(
        (id) =>
          `external_id.eq.${id},external_id.like.${id}::%,external_id.eq.gmail:${id},external_id.like.gmail:${id}::%`
      )
      .join(",");
    const { data, error } = await sb
      .from("contact_touches")
      .select("id,contact_id,external_id")
      .eq("source", "gmail")
      .or(or);
    if (error) {
      console.error("[touches.purgeDrafts] read", error.message);
    } else {
      const rows = (data ?? []).filter((row) =>
        chunk.some((id) =>
          gmailTouchExternalIdMatches(row.external_id as string | null, id)
        )
      );
      if (rows.length) {
        const touchIds = rows.map((row) => row.id as string);
        const { error: delErr } = await sb
          .from("contact_touches")
          .delete()
          .in("id", touchIds);
        if (delErr) {
          console.error("[touches.purgeDrafts] delete", delErr.message);
        } else {
          removed += touchIds.length;
          for (const row of rows) {
            if (row.contact_id) contactIds.add(row.contact_id as string);
          }
        }
      }
    }

    // Sent Today / Engaged Today also read rr_touches.
    try {
      const pub = createPublicServiceRoleClient();
      await pub.from("rr_touches").delete().eq("source", "gmail").or(or);
    } catch (err) {
      console.error("[touches.purgeDrafts] rr_touches", err);
    }
  }

  await Promise.all([...contactIds].map((id) => restampContactTouchState(id)));
  return { removed, listed };
}

const RECENT_TOUCH_VERIFY_MS = 48 * 60 * 60 * 1000;

/**
 * Find message ids for recent outbound Gmail touches that should not count:
 * still a draft, never landed in Sent, or the message was discarded (404)
 * after a draft autosave rotated the id.
 */
async function collectUnsentRecentGmailTouchIds(
  sb: ReturnType<typeof createServiceRoleClient>,
  tokens: GoogleAccessToken[]
): Promise<string[]> {
  const since = new Date(Date.now() - RECENT_TOUCH_VERIFY_MS).toISOString();
  const { data, error } = await sb
    .from("contact_touches")
    .select("id,external_id")
    .eq("source", "gmail")
    .eq("channel", "email")
    .eq("direction", "outbound")
    .gte("touched_at", since)
    .limit(200);
  if (error) {
    console.error("[touches.purgeDrafts] recent read", error.message);
    return [];
  }

  const byMessage = new Map<
    string,
    { externalIds: string[]; mailbox: "advisors" | "personal" }
  >();
  for (const row of data ?? []) {
    const externalId = row.external_id as string | null;
    const messageId = parseGmailTouchMessageId(externalId);
    if (!messageId) continue;
    const existing = byMessage.get(messageId);
    if (existing) {
      if (externalId) existing.externalIds.push(externalId);
    } else {
      byMessage.set(messageId, {
        externalIds: externalId ? [externalId] : [],
        mailbox: gmailTouchMailboxKind(externalId),
      });
    }
  }
  if (!byMessage.size) return [];

  const dropIds: string[] = [];
  for (const [messageId, meta] of byMessage) {
    const verdict = await classifyRecentGmailTouch(
      messageId,
      meta.mailbox,
      tokens
    );
    if (verdict === "drop") dropIds.push(messageId);
  }
  return dropIds;
}

async function classifyRecentGmailTouch(
  messageId: string,
  mailbox: "advisors" | "personal",
  tokens: GoogleAccessToken[]
): Promise<"keep" | "drop" | "unknown"> {
  const preferredProvider =
    mailbox === "personal" ? GOOGLE_GMAIL : GOOGLE_ADVISORS;
  const ordered = [
    ...tokens.filter((t) => t.provider === preferredProvider),
    ...tokens.filter((t) => t.provider !== preferredProvider),
  ];
  if (!ordered.length) return "unknown";

  let preferredMissing = false;
  for (const account of ordered) {
    const result = await getGmailMessageLabels(messageId, account.token);
    if (result.status === "ok") {
      return shouldCountGmailMessageForTouch({
        labelIds: result.labelIds,
        fromMe: true,
      })
        ? "keep"
        : "drop";
    }
    if (result.status === "missing") {
      if (account.provider === preferredProvider) preferredMissing = true;
      continue;
    }
    // Auth / rate-limit errors: do not guess.
    return "unknown";
  }

  // Gone from the mailbox that owns this id encoding (discarded draft).
  if (preferredMissing) return "drop";
  return "unknown";
}

/**
 * Record a sync run's result into jasonos.outreach_sync_state (latest per
 * source) and append a row to jasonos.sync_log (full history).
 */
export async function recordSyncState(
  source: TouchSource,
  payload: Record<string, unknown>,
  runId?: string | null
): Promise<void> {
  const client = createServiceRoleClient();
  await client
    .from("outreach_sync_state")
    .upsert(
      {
        source,
        last_synced_at: new Date().toISOString(),
        last_result: payload,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "source" }
    )
    .then(
      () => undefined,
      (err) => console.error("[outreach.recordSyncState]", err)
    );
  await appendSyncLog(source, payload, runId);
}
