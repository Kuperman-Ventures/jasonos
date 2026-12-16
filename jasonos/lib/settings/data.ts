import "server-only";

import { createPublicClient, createPublicServiceRoleClient } from "@/lib/supabase/server";
import {
  EMPTY_GOOGLE_CONNECTION_STATUS,
  getGoogleConnectionStatus,
  type GoogleConnectionStatus,
} from "@/lib/integrations/google-tokens";
import {
  emptyOutlookConnectionStatus,
  getOutlookConnectionStatus,
  type OutlookConnectionStatus,
} from "@/lib/integrations/outlook-tokens";
import { overlayGoogleOauthOntoServices } from "./google-status";
import {
  DEFAULT_MEETING_FOLLOWUP_PROMPT,
  normalizeMeetingFollowupPrompt,
  resolveMeetingFollowupPrompt,
} from "@/lib/outreach/meeting-followup-prompt";
import { normalizeAboutJason } from "@/lib/outreach/about-jason";
import {
  DEFAULT_BRIEF_SECTIONS,
  DEFAULT_RELATIONSHIP_BRIEF_PROMPT,
  normalizeRelationshipBriefPrompt,
  parseBriefSections,
  resolveRelationshipBriefPrompt,
  type BriefSectionFlags,
} from "@/lib/outreach/relationship-brief";
import {
  SERVICE_DEFINITIONS,
  envStatus,
  type HealthStatus,
  type ServiceStatus,
} from "./services";

export interface ServiceConnection {
  id?: string;
  service_name: string;
  status: ServiceStatus;
  /** false = turned off in Settings; skipped on Sync / Check All. */
  enabled: boolean;
  connection_type: string;
  config: Record<string, unknown>;
  api_key_masked: string | null;
  connected_at: string | null;
  last_health_check: string | null;
  health_status: HealthStatus | null;
  health_details: string | null;
  error_message: string | null;
}

export interface SettingsPayload {
  services: ServiceConnection[];
  /** Effective Follow Up guidance (stored override or default). */
  meetingFollowupPrompt: string;
  /** True when meetingFollowupPrompt is a saved override, not the default. */
  meetingFollowupPromptCustom: boolean;
  /** In-code default, for Reset. */
  meetingFollowupPromptDefault: string;
  /** Freeform About Jason for intro emails (Settings). */
  aboutJason: string;
  relationshipBriefPrompt: string;
  relationshipBriefPromptCustom: boolean;
  relationshipBriefPromptDefault: string;
  relationshipBriefPromptVersion: number;
  relationshipBriefSections: BriefSectionFlags;
  relationshipBriefPromptUpdatedAt: string | null;
  lastChecked: string | null;
  authRequired: boolean;
  supabaseConfigured: boolean;
  dispatch: {
    pendingCount: number;
    lastCompletedAt: string | null;
  };
  googleAccounts: GoogleConnectionStatus;
  outlookAccount: OutlookConnectionStatus;
  analytics: {
    ok: boolean;
    permission: boolean;
    message: string;
    links: { label: string; href: string }[];
  };
}

function publicSupabaseConfigured() {
  return !!process.env.NEXT_PUBLIC_SUPABASE_URL && !!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
}

export async function getSettingsPayload(): Promise<SettingsPayload> {
  const configured = publicSupabaseConfigured();
  const [googleAccounts, outlookAccount, analytics] = await Promise.all([
    getGoogleConnectionStatus().catch(
      (): GoogleConnectionStatus => ({ ...EMPTY_GOOGLE_CONNECTION_STATUS })
    ),
    getOutlookConnectionStatus().catch(() => emptyOutlookConnectionStatus()),
    import("@/lib/site-traffic/ga")
      .then((mod) => mod.checkAnalyticsAccess())
      .catch(() => ({
        ok: false,
        permission: false,
        message: "Google Analytics could not be checked.",
        links: [],
      })),
  ]);

  if (!configured) {
    return { ...attachMailboxStatus(fallbackPayload(false), googleAccounts, outlookAccount), analytics };
  }

  const supabase = await createPublicClient();
  const { data: userData } = await supabase.auth.getUser();
  const user = userData.user;
  if (!user) {
    return { ...attachMailboxStatus(fallbackPayload(true), googleAccounts, outlookAccount), analytics };
  }

  await seedConnections(user.id);

  const [{ data: connectionRows }, { data: prefs }, dispatch] = await Promise.all([
    supabase
      .from("service_connections")
      .select(
        "id,service_name,status,enabled,connection_type,config,api_key_masked,connected_at,last_health_check,health_status,health_details,error_message"
      )
      .eq("user_id", user.id),
    supabase
      .from("user_preferences")
      .select("meeting_followup_prompt,about_jason,relationship_brief_prompt,relationship_brief_prompt_version,relationship_brief_sections,relationship_brief_prompt_updated_at")
      .eq("user_id", user.id)
      .maybeSingle(),
    getDispatchSummary(user.id),
  ]);

  const rowsByName = new Map(
    ((connectionRows ?? []) as ServiceConnection[]).map((row) => [row.service_name, row])
  );

  const services = SERVICE_DEFINITIONS.map((definition) => {
    const row = rowsByName.get(definition.name);
    const inferredStatus = envStatus(definition);
    const enabled = row?.enabled !== false;
    const status = !enabled
      ? ("disabled" as const)
      : (row?.status ?? inferredStatus);
    return {
      id: row?.id,
      service_name: definition.name,
      status,
      enabled,
      connection_type: row?.connection_type ?? definition.connectionType,
      config: row?.config ?? {},
      api_key_masked: row?.api_key_masked ?? null,
      connected_at: row?.connected_at ?? null,
      last_health_check: row?.last_health_check ?? null,
      health_status: !enabled
        ? "unknown"
        : (row?.health_status ?? (inferredStatus === "connected" ? "healthy" : "unknown")),
      health_details: row?.health_details ?? null,
      error_message: !enabled ? null : (row?.error_message ?? null),
    } satisfies ServiceConnection;
  });

  const storedPrompt = normalizeMeetingFollowupPrompt(
    (prefs as PreferencesRow | null)?.meeting_followup_prompt
  );
  const storedBriefPrompt = normalizeRelationshipBriefPrompt(
    (prefs as PreferencesRow | null)?.relationship_brief_prompt
  );

  return attachMailboxStatus(
    {
      services,
      meetingFollowupPrompt: resolveMeetingFollowupPrompt(storedPrompt),
      meetingFollowupPromptCustom: Boolean(storedPrompt),
      meetingFollowupPromptDefault: DEFAULT_MEETING_FOLLOWUP_PROMPT,
      aboutJason: normalizeAboutJason((prefs as PreferencesRow | null)?.about_jason) ?? "",
      relationshipBriefPrompt: resolveRelationshipBriefPrompt(storedBriefPrompt),
      relationshipBriefPromptCustom: Boolean(storedBriefPrompt),
      relationshipBriefPromptDefault: DEFAULT_RELATIONSHIP_BRIEF_PROMPT,
      relationshipBriefPromptVersion:
        Number((prefs as PreferencesRow | null)?.relationship_brief_prompt_version) || 0,
      relationshipBriefSections: parseBriefSections(
        (prefs as PreferencesRow | null)?.relationship_brief_sections
      ),
      relationshipBriefPromptUpdatedAt:
        (prefs as PreferencesRow | null)?.relationship_brief_prompt_updated_at ?? null,
      lastChecked: services
        .map((service) => service.last_health_check)
        .filter((value): value is string => !!value)
        .sort()
        .at(-1) ?? null,
      authRequired: false,
      supabaseConfigured: true,
      dispatch,
      googleAccounts,
      outlookAccount,
      analytics,
    },
    googleAccounts,
    outlookAccount
  );
}

async function warnMailboxCapabilityGaps(
  google: GoogleConnectionStatus,
  outlook: OutlookConnectionStatus
): Promise<void> {
  try {
    const { notify } = await import("@/lib/notify");
    const gaps: { title: string; body: string }[] = [];
    if (google.advisorsMissingScopes.length && google.advisorsError) {
      gaps.push({
        title: "Advisors Google missing permissions",
        body: google.advisorsError,
      });
    }
    if (google.gmailMissingScopes.length && google.gmailError) {
      gaps.push({
        title: "Personal Gmail missing permissions",
        body: google.gmailError,
      });
    }
    if (outlook.missingScopes.length && outlook.error) {
      gaps.push({
        title: "Outlook missing permissions",
        body: outlook.error,
      });
    }
    for (const gap of gaps) {
      await notify({
        source: "settings",
        title: gap.title,
        body: gap.body,
        severity: "warn",
        category: "error",
      });
    }
  } catch {
    // Settings must still load if notify fails.
  }
}

function attachMailboxStatus(
  payload: SettingsPayload,
  googleAccounts: GoogleConnectionStatus,
  outlookAccount: OutlookConnectionStatus
): SettingsPayload {
  // Fire-and-forget Action Queue warnings for permission gaps (deduped by title).
  void warnMailboxCapabilityGaps(googleAccounts, outlookAccount);
  return {
    ...payload,
    googleAccounts,
    outlookAccount,
    services: overlayGoogleOauthOntoServices(payload.services, googleAccounts),
  };
}

interface PreferencesRow {
  meeting_followup_prompt?: string | null;
  about_jason?: string | null;
  relationship_brief_prompt?: string | null;
  relationship_brief_prompt_version?: number | null;
  relationship_brief_sections?: unknown;
  relationship_brief_prompt_updated_at?: string | null;
}

async function seedConnections(userId: string) {
  try {
    const supabase = createPublicServiceRoleClient();
    const rows = SERVICE_DEFINITIONS.map((service) => ({
      user_id: userId,
      service_name: service.name,
      status: envStatus(service),
      enabled: true,
      connection_type: service.connectionType,
      health_status: envStatus(service) === "connected" ? "healthy" : "unknown",
      config: service.name === "dispatch" ? { enabled: true, polling_interval_minutes: 2 } : {},
      connected_at: envStatus(service) === "connected" ? new Date().toISOString() : null,
    }));
    await supabase.from("service_connections").upsert(rows, {
      onConflict: "user_id,service_name",
      ignoreDuplicates: true,
    });
  } catch (error) {
    console.error("[settings] seed connections failed:", error);
  }
}

async function getDispatchSummary(userId: string) {
  try {
    const supabase = createPublicServiceRoleClient();
    const [{ count }, { data }] = await Promise.all([
      supabase
        .from("dispatch_requests")
        .select("id", { count: "exact", head: true })
        .eq("owner_id", userId)
        .eq("status", "pending"),
      supabase
        .from("dispatch_requests")
        .select("completed_at")
        .eq("owner_id", userId)
        .eq("status", "completed")
        .order("completed_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);
    return {
      pendingCount: count ?? 0,
      lastCompletedAt: data?.completed_at ?? null,
    };
  } catch {
    return { pendingCount: 0, lastCompletedAt: null };
  }
}

function fallbackPayload(authRequired: boolean): SettingsPayload {
  const services = SERVICE_DEFINITIONS.map((definition) => {
    const status = envStatus(definition);
    return {
      service_name: definition.name,
      status,
      enabled: true,
      connection_type: definition.connectionType,
      config: definition.name === "dispatch" ? { enabled: true, polling_interval_minutes: 2 } : {},
      api_key_masked: null,
      connected_at: status === "connected" ? new Date().toISOString() : null,
      last_health_check: null,
      health_status: status === "connected" ? "healthy" : "unknown",
      health_details: authRequired ? "Sign in to persist settings." : "Supabase auth is not configured.",
      error_message: null,
    } satisfies ServiceConnection;
  });

  return {
    services,
    meetingFollowupPrompt: DEFAULT_MEETING_FOLLOWUP_PROMPT,
    meetingFollowupPromptCustom: false,
    meetingFollowupPromptDefault: DEFAULT_MEETING_FOLLOWUP_PROMPT,
    aboutJason: "",
    relationshipBriefPrompt: DEFAULT_RELATIONSHIP_BRIEF_PROMPT,
    relationshipBriefPromptCustom: false,
    relationshipBriefPromptDefault: DEFAULT_RELATIONSHIP_BRIEF_PROMPT,
    relationshipBriefPromptVersion: 0,
    relationshipBriefSections: { ...DEFAULT_BRIEF_SECTIONS },
    relationshipBriefPromptUpdatedAt: null,
    lastChecked: null,
    authRequired,
    supabaseConfigured: publicSupabaseConfigured(),
    dispatch: { pendingCount: 0, lastCompletedAt: null },
    googleAccounts: { ...EMPTY_GOOGLE_CONNECTION_STATUS },
    outlookAccount: emptyOutlookConnectionStatus(),
    analytics: {
      ok: false,
      permission: false,
      message: "Google Analytics has not been checked.",
      links: [],
    },
  };
}

