"use server";

import { revalidatePath } from "next/cache";
import { recordUserAction } from "@/lib/actions/action-log";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { appendSyncLog } from "@/lib/outreach/sync-log";
import { listRecentCounterparties } from "@/lib/integrations/gmail";
import {
  buildContactLookup,
  canonicalEmail,
  findNameMatch,
  isAlreadyAContact,
  isBeeperPlaceholderEmail,
  looksLikePersonName,
  normalizePhone,
  type SuggestedNameMatch,
} from "@/lib/outreach/email-matching";
import {
  markCandidatesAddedIfExactEmailKnown,
  nameFromEmail,
  normalizePersonName,
  upsertCandidateSightings,
} from "@/lib/outreach/candidate-capture";
import {
  SUGGESTED_SCAN_DAYS_BACK,
  SUGGESTED_SCAN_DAYS_FORWARD,
  SUGGESTED_SCAN_MESSAGE_MAX,
  capturePartFromUnknown,
  combineSuggestedScanResult,
  humanScanError,
  scanPartFromUnknown,
} from "@/lib/outreach/suggested-scan";
import {
  syncOutreachFromBeeper,
  syncOutreachFromCalendar,
  syncOutreachFromGmail,
} from "@/lib/server-actions/outreach-sync";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ContactCandidate {
  id: string;
  email: string;
  name: string | null;
  phone: string | null;
  company: string | null;
  first_seen: string;
  last_seen: string;
  last_subject: string | null;
  inbound_count: number;
  outbound_count: number;
  status: "new" | "added" | "dismissed";
  /** Same person already in People under this name — offer Merge. */
  nameMatch: SuggestedNameMatch | null;
}

type ActionResult = { ok: true } | { ok: false; error: string };
type AddCandidateResult =
  | { ok: true; contactId: string }
  | { ok: false; error: string };

function hasConfig() {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

// ---------------------------------------------------------------------------
// captureEmailCandidates — scan recent mail, stage unknown counterparties.
// Err toward Suggested. Jason Accepts or Dismisses. Only robots are skipped.
// ---------------------------------------------------------------------------

export async function captureEmailCandidates(opts?: {
  days?: number;
  max?: number;
  runId?: string;
}): Promise<
  | { ok: true; scanned: number; created: number; updated: number; skipped: number }
  | { ok: false; error: string }
> {
  const result = await captureEmailCandidatesInner(opts);
  if (result.ok) {
    if (result.accounts.length) {
      for (const account of result.accounts) {
        await appendSyncLog(
          "suggested",
          {
            ok: true,
            accountEmail: account.accountEmail,
            scanned: account.scanned,
            created: account.created,
            updated: account.updated,
            skipped: account.skipped,
            unmatchedNames: account.newNames,
          },
          opts?.runId
        );
      }
    } else {
      await appendSyncLog(
        "suggested",
        {
          ok: true,
          scanned: result.scanned,
          created: result.created,
          updated: result.updated,
          skipped: result.skipped,
        },
        opts?.runId
      );
    }
  } else if (result.error !== "Not configured") {
    await appendSyncLog(
      "suggested",
      { ok: false, error: result.error },
      opts?.runId
    );
  }
  return result.ok
    ? {
        ok: true,
        scanned: result.scanned,
        created: result.created,
        updated: result.updated,
        skipped: result.skipped,
      }
    : result;
}

// ---------------------------------------------------------------------------
// scanSuggestedContacts — same depth as regular Sync: calendar, Beeper
// (all 1:1 networks when Desktop is open), 90-day inbox pass, Gmail walk.
// ---------------------------------------------------------------------------

export async function scanSuggestedContacts(): Promise<
  | { ok: true; scanned: number; created: number; updated: number; skipped: number }
  | { ok: false; error: string }
> {
  const runId = crypto.randomUUID();
  try {
    // One job at a time so the 90-day inbox pass is not starved.
    const gcal = await syncOutreachFromCalendar({
      daysBack: SUGGESTED_SCAN_DAYS_BACK,
      daysForward: SUGGESTED_SCAN_DAYS_FORWARD,
      runId,
    }).catch(scanPartFromUnknown);
    const beeper = await syncOutreachFromBeeper({
      daysBack: SUGGESTED_SCAN_DAYS_BACK,
      runId,
      budgetMs: 120_000,
    }).catch(scanPartFromUnknown);
    const capture = await captureEmailCandidates({
      days: SUGGESTED_SCAN_DAYS_BACK,
      max: SUGGESTED_SCAN_MESSAGE_MAX,
      runId,
    }).catch(capturePartFromUnknown);
    const gmail = await syncOutreachFromGmail({
      daysBack: SUGGESTED_SCAN_DAYS_BACK,
      runId,
    }).catch(scanPartFromUnknown);

    return combineSuggestedScanResult({
      gmail: {
        ok: gmail.ok,
        candidatesStaged: gmail.candidatesStaged,
        error: gmail.error,
      },
      gcal: {
        ok: gcal.ok,
        candidatesStaged: gcal.candidatesStaged,
        error: gcal.error,
      },
      capture,
      beeper: {
        ok: beeper.ok,
        unavailable: "unavailable" in beeper ? beeper.unavailable : undefined,
        inserted: "inserted" in beeper ? beeper.inserted : undefined,
        matched: "matched" in beeper ? beeper.matched : undefined,
        candidatesStaged:
          "candidatesStaged" in beeper ? beeper.candidatesStaged : undefined,
        error: beeper.error,
      },
    });
  } catch (err) {
    return { ok: false, error: humanScanError(err) };
  }
}

async function captureEmailCandidatesInner(opts?: {
  days?: number;
  max?: number;
}): Promise<
  | {
      ok: true;
      scanned: number;
      created: number;
      updated: number;
      skipped: number;
      accounts: {
        accountEmail: string;
        scanned: number;
        created: number;
        updated: number;
        skipped: number;
        newNames: string[];
      }[];
    }
  | { ok: false; error: string }
> {
  if (!hasConfig()) return { ok: false, error: "Not configured" };

  const days = opts?.days ?? 30;
  const sinceIso = new Date(Date.now() - days * 86_400_000).toISOString();
  const scan = await listRecentCounterparties({
    sinceIso,
    max: opts?.max ?? 250,
  });
  if (!scan.configured) {
    return { ok: false, error: "Gmail is not connected." };
  }
  if (scan.error) return { ok: false, error: scan.error };

  const lookup = await buildContactLookup();
  const byAccount = new Map<string, typeof scan.data>();
  for (const cp of scan.data) {
    const key = cp.accountEmail || "unknown";
    const list = byAccount.get(key) ?? [];
    list.push(cp);
    byAccount.set(key, list);
  }

  const accounts: {
    accountEmail: string;
    scanned: number;
    created: number;
    updated: number;
    skipped: number;
    newNames: string[];
  }[] = [];
  let created = 0;
  let updated = 0;
  let skipped = 0;

  for (const [accountEmail, cps] of byAccount) {
    const staged = await upsertCandidateSightings(
      cps.map((cp) => ({
        email: cp.email,
        name: cp.name ?? null,
        dateIso: cp.dateIso,
        subject: cp.subject ?? null,
        direction: cp.direction,
      })),
      lookup
    );
    created += staged.created;
    updated += staged.updated;
    skipped += staged.skipped;
    accounts.push({
      accountEmail,
      scanned: cps.length,
      created: staged.created,
      updated: staged.updated,
      skipped: staged.skipped,
      newNames: staged.newNames,
    });
  }

  revalidatePath("/outreach/suggested");
  revalidatePath("/settings/sync-log");
  return {
    ok: true,
    scanned: scan.data.length,
    created,
    updated,
    skipped,
    accounts,
  };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function getContactCandidates(): Promise<ContactCandidate[]> {
  if (!hasConfig()) return [];
  // Exact email already on a People row → not a suggestion. Mark those leftover
  // rows added before we read, so they leave the inbox instead of lingering.
  const lookup = await buildContactLookup();
  await markCandidatesAddedIfExactEmailKnown(lookup);

  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("contact_candidates")
    .select("*")
    .eq("status", "new");
  if (error) {
    console.error("[contact-candidates.getContactCandidates]", error);
    return [];
  }
  // Exact email already in People → hide. Name-only matches stay, with a
  // merge target so Jason can attach this address instead of duplicating.
  const rows = ((data ?? []) as Omit<ContactCandidate, "nameMatch">[])
    .filter((r) => {
      if (isAlreadyAContact({ email: r.email, name: r.name }, lookup))
        return false;
      if (
        isBeeperPlaceholderEmail(r.email) &&
        !looksLikePersonName(r.name)
      ) {
        return false;
      }
      return true;
    })
    .map((r) => ({
      ...r,
      nameMatch: findNameMatch(
        { email: r.email, name: r.name, company: r.company },
        lookup
      ),
    }));
  // Rank: merge candidates first, then two-way, then volume, then recent.
  return rows.sort((a, b) => {
    const matchA = a.nameMatch ? 1 : 0;
    const matchB = b.nameMatch ? 1 : 0;
    if (matchA !== matchB) return matchB - matchA;
    const twoWayA = a.inbound_count > 0 && a.outbound_count > 0 ? 1 : 0;
    const twoWayB = b.inbound_count > 0 && b.outbound_count > 0 ? 1 : 0;
    if (twoWayA !== twoWayB) return twoWayB - twoWayA;
    const totalA = a.inbound_count + a.outbound_count;
    const totalB = b.inbound_count + b.outbound_count;
    if (totalA !== totalB) return totalB - totalA;
    return (b.last_seen ?? "").localeCompare(a.last_seen ?? "");
  });
}

export async function getNewCandidateCount(): Promise<number> {
  if (!hasConfig()) return 0;
  // Count the same filtered set the Suggested list shows (excludes exact
  // email matches; name matches stay and count toward the badge).
  return (await getContactCandidates()).length;
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export async function addCandidateAsContact(
  id: string,
  opts?: { mergeIntoContactId?: string }
): Promise<AddCandidateResult> {
  if (!hasConfig()) return { ok: false, error: "Not configured" };
  if (!id) return { ok: false, error: "id is required." };

  const sb = createServiceRoleClient();
  const { data: cand, error: readErr } = await sb
    .from("contact_candidates")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (readErr) return { ok: false, error: readErr.message };
  if (!cand) return { ok: false, error: "Candidate not found." };

  const email = cand.email as string;
  const placeholder = isBeeperPlaceholderEmail(email);
  const canon = placeholder ? "" : canonicalEmail(email);
  const lookup = await buildContactLookup();
  const header = (cand.name as string | null)
    ? `${cand.name} <${email}>`
    : email;

  // Already added earlier — still return the contact so the caller can open
  // the modal for setup.
  if (cand.status === "added") {
    const existing =
      lookup.resolveEmail(email) ??
      (opts?.mergeIntoContactId
        ? lookup.rows.find((r) => r.id === opts.mergeIntoContactId)
        : undefined) ??
      lookup.resolve(header);
    if (existing) return { ok: true, contactId: existing.id };
    return { ok: false, error: "Contact was marked added but could not be found." };
  }

  let contactId: string;
  const byEmail = placeholder ? undefined : lookup.resolveEmail(email);
  const mergeTarget = opts?.mergeIntoContactId
    ? lookup.rows.find((r) => r.id === opts.mergeIntoContactId)
    : undefined;
  if (opts?.mergeIntoContactId && !mergeTarget) {
    return { ok: false, error: "That People row is gone. Add as new instead." };
  }
  const existingContact = byEmail ?? mergeTarget;

  if (existingContact) {
    contactId = existingContact.id;
    if (!placeholder && canon) {
      const hasEmail = existingContact.emails.some(
        (e) => canonicalEmail(e) === canon
      );
      if (!hasEmail) {
        const { error: enrichErr } = await sb
          .from("contacts")
          .update({ emails: [...existingContact.emails, email] })
          .eq("id", existingContact.id);
        if (enrichErr) return { ok: false, error: enrichErr.message };
      }
    }
  } else {
    const name =
      normalizePersonName(cand.name as string | null) ||
      (placeholder ? "" : nameFromEmail(email));
    if (!name) return { ok: false, error: "Need a name to add this person." };
    const phone =
      normalizePhone((cand.phone as string | null) ?? "") ??
      (placeholder ? normalizePhone(email.split("@")[0] ?? "") : null);
    const { data: inserted, error: insErr } = await sb
      .from("contacts")
      .insert({
        name,
        emails: placeholder ? [] : [email],
        ...(phone ? { phone } : {}),
        tags: placeholder ? ["source:beeper"] : ["source:email"],
      })
      .select("id")
      .single();
    if (insErr) return { ok: false, error: insErr.message };
    contactId = inserted.id as string;
  }

  const { error: updErr } = await sb
    .from("contact_candidates")
    .update({ status: "added", updated_at: new Date().toISOString() })
    .eq("id", id);
  if (updErr) return { ok: false, error: updErr.message };

  const addedName =
    (typeof cand.name === "string" && cand.name.trim()) ||
    (typeof cand.email === "string" && cand.email.trim()) ||
    "Suggested contact";
  await recordUserAction({
    verb: "Added",
    area: "Suggested",
    subject: addedName,
    targetTable: "contact_candidates",
    targetId: id,
  });

  revalidatePath("/outreach/suggested");
  revalidatePath("/outreach/people");
  revalidatePath("/outreach/queue");
  return { ok: true, contactId };
}

export async function dismissCandidate(id: string): Promise<ActionResult> {
  if (!hasConfig()) return { ok: false, error: "Not configured" };
  if (!id) return { ok: false, error: "id is required." };
  const sb = createServiceRoleClient();
  const { data: row } = await sb
    .from("contact_candidates")
    .select("name,email")
    .eq("id", id)
    .maybeSingle();
  const { error } = await sb
    .from("contact_candidates")
    .update({ status: "dismissed", updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  const name =
    (typeof row?.name === "string" && row.name.trim()) ||
    (typeof row?.email === "string" && row.email.trim()) ||
    "Suggested contact";
  await recordUserAction({
    verb: "Dismissed",
    area: "Suggested",
    subject: name,
    targetTable: "contact_candidates",
    targetId: id,
  });
  revalidatePath("/outreach/suggested");
  return { ok: true };
}
