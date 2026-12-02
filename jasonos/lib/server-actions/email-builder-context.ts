"use server";

// Load the same multi-source relationship history outreach drafting uses,
// plus a cached relationship brief when one exists.
// Brief is loaded with a fast direct read (no stats fan-out) so Custom Comms
// does not time out and silently draft without the card brief.

import { createServiceRoleClient } from "@/lib/supabase/server";
import {
  loadContactContext,
  gatherGmailHistory,
  gatherHubSpotHistory,
  gatherGranolaHistory,
  gatherWisprHistory,
  gatherFirefliesHistory,
  type ContactContext,
  type DraftSource,
  type GmailHistory,
  type HubSpotHistory,
  type SearchHistory,
} from "@/lib/server-actions/draft-from-history";
import { getCachedRelationshipBrief } from "@/lib/server-actions/relationship-brief";
import {
  draftStanceFromRelationshipContext,
  formatRelationshipContextForPrompt,
  relationshipContextHasSignal,
  relationshipContextSourceLabels,
  type DraftRelationshipStance,
  type RelationshipContextInput,
} from "@/lib/email-builder/format-relationship-context";

export type EmailBuilderRelationshipContext = {
  promptBlock: string;
  hasSignal: boolean;
  sourceNames: string[];
  stance: DraftRelationshipStance;
  stanceInstructions: string;
};

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise
      .then((v) => resolve(v))
      .catch(() => resolve(fallback))
      .finally(() => clearTimeout(timer));
  });
}

function settledValue<T>(result: PromiseSettledResult<T>, fallback: T): T {
  return result.status === "fulfilled" ? result.value : fallback;
}

async function getRecentTouches(
  contactId: string
): Promise<RelationshipContextInput["recentTouches"]> {
  const sb = createServiceRoleClient();
  const { data, error } = await sb
    .from("contact_touches")
    .select("id,channel,direction,touched_at,brief")
    .eq("contact_id", contactId)
    .order("touched_at", { ascending: false })
    .limit(10);

  if (error) {
    console.error("[email-builder-context.touches]", error.message);
    return [];
  }
  return (data ?? []).map((row) => ({
    touched_at: row.touched_at as string,
    channel: row.channel as string,
    direction: row.direction as string,
    brief: (row.brief as string) ?? null,
  }));
}

function stubContext(contactId: string, recipient: {
  name: string;
  firm: string | null;
  title: string | null;
  email: string | null;
}): ContactContext {
  return {
    id: contactId,
    name: recipient.name,
    emails: recipient.email ? [recipient.email] : [],
    linkedin_url: null,
    title: recipient.title,
    intent: null,
    personal_goal: null,
    last_touch_date: null,
    source_ids: {},
    tags: [],
    firm: recipient.firm,
    specialty: null,
    recruiterStrategicNotes: null,
    recruiterScores: null,
    hubspotContactId: null,
    primaryEmail: recipient.email,
  };
}

/**
 * Pull Gmail, HubSpot, Granola, Wispr, Fireflies, JasonOS touches, and the
 * cached relationship brief for Custom Comms (Builder + Templates).
 * Failures per-source are soft; the brief is prioritized and given a longer budget.
 */
export async function loadEmailBuilderRelationshipContext(input: {
  contactId: string;
  recipient: {
    name: string;
    firm: string | null;
    title: string | null;
    email: string | null;
  };
}): Promise<EmailBuilderRelationshipContext> {
  const baseCtx = await loadContactContext(input.contactId);
  const stubCtx = baseCtx ?? stubContext(input.contactId, input.recipient);

  // Brief first / in parallel with a longer timeout — this is what the contact
  // card already shows and must reach the draft prompt.
  const briefPromise = withTimeout(
    getCachedRelationshipBrief(input.contactId),
    10_000,
    null
  );

  const [hubspot, gmail, granola, wispr, fireflies, touches, brief] =
    await Promise.allSettled([
      withTimeout(gatherHubSpotHistory(stubCtx), 5_000, {
        found: false,
      } as HubSpotHistory),
      withTimeout(gatherGmailHistory(stubCtx, { depth: "draft" }), 30_000, {
        found: false,
      } as GmailHistory),
      withTimeout(gatherGranolaHistory(stubCtx), 20_000, {
        found: false,
      } as SearchHistory),
      withTimeout(gatherWisprHistory(stubCtx), 20_000, {
        found: false,
      } as SearchHistory),
      withTimeout(gatherFirefliesHistory(stubCtx), 5_000, {
        found: false,
      } as SearchHistory),
      withTimeout(
        getRecentTouches(input.contactId),
        3_000,
        [] as RelationshipContextInput["recentTouches"]
      ),
      briefPromise,
    ]);

  const gmailResult = settledValue(gmail, { found: false } as GmailHistory);
  const hubspotResult = settledValue(hubspot, { found: false } as HubSpotHistory);
  const granolaResult = settledValue(granola, { found: false } as SearchHistory);
  const wisprResult = settledValue(wispr, { found: false } as SearchHistory);
  const firefliesResult = settledValue(fireflies, {
    found: false,
  } as SearchHistory);
  const touchesResult = settledValue(touches, []);
  const briefResult = settledValue(brief, null);

  const sources: DraftSource[] = [
    {
      source: "gmail",
      found: gmailResult.found,
      summary: gmailResult.summary,
      url: gmailResult.threadUrl,
    },
    {
      source: "hubspot",
      found: hubspotResult.found,
      summary: hubspotResult.summary,
      url: hubspotResult.contactUrl,
    },
    {
      source: "granola",
      found: granolaResult.found,
      summary: granolaResult.summary,
      url: granolaResult.url,
    },
    {
      source: "wispr",
      found: wisprResult.found,
      summary: wisprResult.summary,
      url: wisprResult.url,
    },
    {
      source: "fireflies",
      found: firefliesResult.found,
      summary: firefliesResult.summary,
      url: firefliesResult.url,
    },
    {
      source: "rr_recruiter",
      found: !!stubCtx.recruiterStrategicNotes,
      summary: stubCtx.recruiterStrategicNotes ?? undefined,
    },
  ];

  const packed: RelationshipContextInput = {
    sources,
    recentTouches: touchesResult,
    brief: briefResult,
    stats: null,
  };
  const stance = draftStanceFromRelationshipContext(packed);

  return {
    promptBlock: [
      formatRelationshipContextForPrompt(packed),
      "",
      stance.instructions,
    ].join("\n"),
    hasSignal: relationshipContextHasSignal(packed),
    sourceNames: relationshipContextSourceLabels(packed),
    stance: stance.stance,
    stanceInstructions: stance.instructions,
  };
}
