import "server-only";

import { z } from "zod";
import { requireJasonosUser } from "@/lib/auth/require";
import { hashMcpToken } from "@/lib/mcp/auth";
import { resolveStoredApiKey } from "@/lib/integrations/stored-api-key";
import { createPublicServiceRoleClient } from "@/lib/supabase/server";
import { getGoogleConnectionStatus } from "@/lib/integrations/google-tokens";
import {
  DEFAULT_MEETING_FOLLOWUP_PROMPT,
  normalizeMeetingFollowupPrompt,
  resolveMeetingFollowupPrompt,
} from "@/lib/outreach/meeting-followup-prompt";
import {
  DEFAULT_BRIEF_SECTIONS,
  DEFAULT_RELATIONSHIP_BRIEF_PROMPT,
  normalizeRelationshipBriefPrompt,
  parseBriefSections,
  resolveRelationshipBriefPrompt,
  unknownBriefVariables,
  type BriefSectionFlags,
} from "@/lib/outreach/relationship-brief";
import {
  SERVICE_DEFINITIONS,
  envStatus,
  getServiceDefinition,
  isServiceConnectionEnabled,
  maskSecret,
  statusFromConnectionCheck,
  type HealthStatus,
  type ServiceStatus,
} from "./services";
import { summarizeGoogleMailboxes } from "./google-status";
import {
  describeBeeperTokenProblem,
  interpretBeeperAuthStatuses,
  isAuthDeniedStatus,
  isLocalBeeperBase,
  pickBeeperConnectionConfig,
} from "@/lib/integrations/beeper-health";

const CredentialsSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));
const ServiceNameSchema = z.enum(SERVICE_DEFINITIONS.map((service) => service.name) as [string, ...string[]]);

export const TestConnectionSchema = z.object({
  service_name: ServiceNameSchema,
  credentials: CredentialsSchema.optional(),
});

export const SaveConnectionSchema = z.object({
  service_name: ServiceNameSchema,
  credentials: CredentialsSchema.optional(),
  disconnect: z.boolean().optional(),
});

export const SetServiceEnabledSchema = z.object({
  service_name: ServiceNameSchema,
  enabled: z.boolean(),
});

export const SaveMeetingFollowupPromptSchema = z.object({
  /** Empty / whitespace clears the override and restores the default. */
  prompt: z.string().max(20_000),
  reset: z.boolean().optional(),
});

export const SaveAboutJasonSchema = z.object({
  aboutJason: z.string().max(20_000),
});

export const SaveRelationshipBriefPromptSchema = z.object({
  prompt: z.string().max(20_000),
  reset: z.boolean().optional(),
  sections: z
    .object({
      summary: z.boolean(),
      helped: z.boolean(),
      topics: z.boolean(),
      commitments: z.boolean(),
      remember: z.boolean(),
      next_move: z.boolean(),
    })
    .optional(),
});

export interface ConnectionTestResult {
  success: boolean;
  message: string;
  account_name?: string;
  health_status: HealthStatus;
  status?: ServiceStatus;
  metadata?: Record<string, unknown>;
}

async function getUserId() {
  const { userId } = await requireJasonosUser();
  return userId;
}

async function getUserContext() {
  const { supabase, userId } = await requireJasonosUser();
  return { supabase, userId };
}

export async function testServiceConnection(
  serviceName: string,
  credentials: Record<string, string | number | boolean> = {}
): Promise<ConnectionTestResult> {
  const service = getServiceDefinition(serviceName);
  if (!service) {
    return { success: false, message: "Unknown service", health_status: "down" };
  }

  if (serviceName === "gmail" || serviceName === "google_calendar") {
    const google = await getGoogleConnectionStatus();
    const summary = summarizeGoogleMailboxes([
      {
        label: "Advisors Google",
        connected: google.advisorsConnected,
        needsReconnect: google.advisorsNeedsReconnect,
        error: google.advisorsError,
        missingScopes: google.advisorsMissingScopes,
      },
      {
        label: "Personal Gmail",
        connected: google.gmailConnected,
        needsReconnect: google.gmailNeedsReconnect,
        error: google.gmailError,
        missingScopes: google.gmailMissingScopes,
      },
    ]);
    return {
      success: summary.success,
      message: summary.error_message ?? summary.health_details,
      health_status: summary.health_status,
      status: summary.status,
    };
  }

  if (service.connectionType === "mcp") {
    return {
      success: true,
      message: "Managed via Cursor MCP. Reachability is verified from Cursor, not this page.",
      health_status: "healthy",
    };
  }

  if (serviceName === "wispr") {
    try {
      const { testWisprConnection } = await import("@/lib/integrations/wispr");
      const result = await testWisprConnection();
      return {
        success: result.ok,
        message: result.message,
        account_name: result.accountName,
        health_status: result.ok ? "healthy" : "down",
        status: result.ok ? "connected" : "not_configured",
      };
    } catch (error) {
      return failed(error, "Wispr Notetaker verification failed.");
    }
  }

  if (service.connectionType === "env_var") {
    const status = envStatus(service);
    return {
      success: status === "connected",
      message: status === "connected" ? "Required environment variables are present." : "Missing environment variables.",
      health_status: status === "connected" ? "healthy" : "down",
      metadata: { env_vars: service.envVars ?? [] },
    };
  }

  if (serviceName === "dispatch") {
    let userId: string | null = null;
    try {
      userId = await getUserId();
    } catch {
      const { resolveJasonosOwnerUserId } = await import("@/lib/integrations/owner");
      userId = await resolveJasonosOwnerUserId();
    }
    if (!userId) {
      return {
        success: false,
        message: "Dispatch has no owner to check.",
        health_status: "down",
      };
    }
    const supabase = createPublicServiceRoleClient();
    const { count } = await supabase
      .from("dispatch_requests")
      .select("id", { count: "exact", head: true })
      .eq("owner_id", userId)
      .eq("status", "pending");
    return {
      success: true,
      message: `Dispatch bridge reachable. ${count ?? 0} pending request(s).`,
      health_status: "healthy",
      metadata: { pending_requests: count ?? 0 },
    };
  }

  if (serviceName === "icloud_calendar") {
    let appleId = stringCredential(credentials.apple_id);
    let appPassword = stringCredential(credentials.api_key);
    if (!appleId || !appPassword) {
      try {
        const publicDb = createPublicServiceRoleClient();
        const { data } = await publicDb
          .from("service_connections")
          .select("config")
          .eq("service_name", "icloud_calendar")
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        const cfg = (data?.config ?? {}) as {
          apple_id?: string;
          access_token?: string;
        };
        if (!appleId) appleId = cfg.apple_id?.trim() || undefined;
        if (!appPassword) appPassword = cfg.access_token?.trim() || undefined;
      } catch {
        // ignore
      }
    }
    if (!appleId || !appPassword) {
      return {
        success: false,
        message:
          "Paste your Apple ID email and an app-specific password from account.apple.com.",
        health_status: "down",
      };
    }
    try {
      const { probeICloudCalDav } = await import("@/lib/integrations/icloud-caldav");
      const probe = await probeICloudCalDav({
        appleId,
        appPassword,
      });
      if (!probe.ok) {
        return {
          success: false,
          message: probe.message,
          health_status: "down",
          status: "error",
        };
      }
      return {
        success: true,
        message: probe.message,
        account_name: appleId,
        health_status: "healthy",
        status: "connected",
      };
    } catch (error) {
      return failed(error, "iCloud Calendar check failed.");
    }
  }

  const key = stringCredential(credentials.api_key) ?? process.env[service.envVars?.[0] ?? ""];
  // These services load a saved Settings token below when the form omits api_key.
  if (
    !key &&
    serviceName !== "beeper" &&
    serviceName !== "jasonos_mcp" &&
    serviceName !== "firecrawl" &&
    serviceName !== "granola" &&
    serviceName !== "leaddelta" &&
    serviceName !== "prioritize" &&
    serviceName !== "beehiiv" &&
    serviceName !== "apollo" &&
    serviceName !== "vercel_analytics"
  ) {
    return { success: false, message: "API key is required.", health_status: "down" };
  }

  if (serviceName === "prioritize") {
    let secret = stringCredential(credentials.api_key);
    let baseUrl = stringCredential(credentials.base_url);
    if (!secret || !baseUrl) {
      try {
        const publicDb = createPublicServiceRoleClient();
        const { data } = await publicDb
          .from("service_connections")
          .select("config")
          .eq("service_name", "prioritize")
          .order("updated_at", { ascending: false })
          .limit(5);
        for (const row of data ?? []) {
          const cfg = (row.config ?? {}) as { access_token?: string; base_url?: string };
          if (!secret) secret = cfg.access_token?.trim() || undefined;
          if (!baseUrl) baseUrl = cfg.base_url?.trim() || undefined;
        }
      } catch {
        // fall through to env
      }
    }
    secret = secret || process.env.PRIORITIZE_IMPORT_SECRET?.trim() || undefined;
    if (!secret) {
      return {
        success: false,
        message:
          "Paste the same PRIORITIZE_IMPORT_SECRET you set on the Prioritize Vercel project.",
        health_status: "down",
        status: "not_configured",
      };
    }
    try {
      const { testPrioritizeConnection } = await import("@/lib/integrations/prioritize");
      const probe = await testPrioritizeConnection({ secret, baseUrl });
      if (!probe.ok) {
        return {
          success: false,
          message: probe.message,
          health_status: "down",
          status: "error",
        };
      }
      return {
        success: true,
        message: probe.message,
        health_status: "healthy",
        status: "connected",
      };
    } catch (error) {
      return failed(error, "Prioritize check failed.");
    }
  }

  if (serviceName === "stripe") {
    try {
      const res = await fetch("https://api.stripe.com/v1/account", {
        headers: { Authorization: `Bearer ${key}` },
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`Stripe returned ${res.status}`);
      const account = (await res.json()) as {
        id?: string;
        settings?: { dashboard?: { display_name?: string } };
        business_profile?: { name?: string };
      };
      return {
        success: true,
        message: "Stripe account verified.",
        account_name: account.settings?.dashboard?.display_name ?? account.business_profile?.name ?? account.id,
        health_status: "healthy",
      };
    } catch (error) {
      return failed(error, "Stripe verification failed.");
    }
  }

  if (serviceName === "lemon_squeezy") {
    if (!key) {
      return { success: false, message: "API key is required.", health_status: "down" };
    }
    const storeId = stringCredential(credentials.store_id) ?? process.env.LEMON_SQUEEZY_STORE_ID;
    const path = storeId ? `/stores/${storeId}` : "/stores";
    return fetchJsonApi("https://api.lemonsqueezy.com/v1", path, key, "Lemon Squeezy");
  }

  if (serviceName === "hubspot") {
    if (!key) {
      return { success: false, message: "API key is required.", health_status: "down" };
    }
    return fetchHubSpot(key);
  }

  if (serviceName === "beeper") {
    let beeperKey = stringCredential(credentials.api_key);
    let savedBase: string | undefined;
    if (!beeperKey || !stringCredential(credentials.base_url)) {
      try {
        const publicDb = createPublicServiceRoleClient();
        const { data } = await publicDb
          .from("service_connections")
          .select("config")
          .eq("service_name", "beeper")
          .order("updated_at", { ascending: false })
          .limit(10);
        const cfg = pickBeeperConnectionConfig(
          (data ?? []).map((row) => (row.config ?? {}) as {
            access_token?: string;
            base_url?: string;
          })
        );
        if (!beeperKey) beeperKey = cfg.access_token?.trim() || undefined;
        savedBase = cfg.base_url?.trim().replace(/\/$/, "") || undefined;
      } catch {
        // ignore
      }
    }
    beeperKey = beeperKey || process.env.BEEPER_ACCESS_TOKEN?.trim() || undefined;
    if (!beeperKey) {
      return {
        success: false,
        message: "Paste a Desktop API access token (or set BEEPER_ACCESS_TOKEN).",
        health_status: "down",
      };
    }
    const tokenProblem = describeBeeperTokenProblem(beeperKey);
    if (tokenProblem) {
      return {
        success: false,
        message: tokenProblem,
        health_status: "down",
      };
    }
    const base =
      stringCredential(credentials.base_url)?.replace(/\/$/, "") ||
      process.env.BEEPER_DESKTOP_BASE_URL?.trim().replace(/\/$/, "") ||
      savedBase ||
      "http://127.0.0.1:23373";
    const expiredResult = {
      success: false as const,
      status: "expired" as const,
      message:
        "Beeper token expired. In Beeper Desktop → Settings → Integrations → Approved connections, create a new token, paste it here, click Save, then Test Connection.",
      health_status: "down" as const,
    };
    const unreachableResult = {
      success: false as const,
      status: "error" as const,
      message: `Couldn’t reach ${base}. Beeper Desktop has to be open on that Mac, and Tailscale Funnel has to be answering, or Sync cannot read texts.`,
      health_status: "down" as const,
      metadata: { base_url: base },
    };
    try {
      // Tailscale Funnel / Cloudflare tunnels are often slower than localhost.
      const remote = !isLocalBeeperBase(base);
      const info = await beeperGet(base, "/v1/info", beeperKey, remote ? 20_000 : 8_000);
      const accounts =
        info.ok && !isAuthDeniedStatus(info.status)
          ? await beeperGet(base, "/v1/accounts", beeperKey, remote ? 25_000 : 10_000)
          : null;
      const probe = interpretBeeperAuthStatuses(
        info.status,
        accounts?.status ?? null
      );
      if (probe.kind === "expired") return expiredResult;
      if (probe.kind === "unreachable") return unreachableResult;
      if (probe.kind === "bad_response") {
        return {
          success: false,
          status: "error" as const,
          message: `Beeper at ${base} responded ${probe.status}. Desktop is not answering on that address.`,
          health_status: "down",
        };
      }
      return {
        success: true,
        message:
          "Beeper token works. Click Save if you just pasted a new one. Leave Desktop open when you hit Sync.",
        health_status: "healthy",
        metadata: { base_url: base },
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : "";
      if (/ByteString|Invalid character in header/i.test(detail)) {
        return {
          success: false,
          message:
            "That looks like a Sync error message pasted into the token field. Create a new Desktop API token in Beeper → Settings → Integrations → Approved connections and paste only the token.",
          health_status: "down",
        };
      }
      return unreachableResult;
    }
  }

  if (serviceName === "granola") {
    let granolaKey = stringCredential(credentials.api_key);
    if (!granolaKey) {
      try {
        const { resolveGranolaApiKey } = await import("@/lib/integrations/granola");
        granolaKey = (await resolveGranolaApiKey()) || undefined;
      } catch {
        // ignore
      }
    }
    granolaKey = granolaKey || process.env.GRANOLA_API_KEY?.trim() || undefined;
    if (!granolaKey) {
      return {
        success: false,
        message: "Paste a Granola API key. In the Granola app: Settings → Connectors → API keys. Include Personal notes.",
        health_status: "down",
      };
    }
    try {
      const res = await fetch("https://public-api.granola.ai/v1/notes?page_size=1", {
        headers: { Authorization: `Bearer ${granolaKey}`, Accept: "application/json" },
        cache: "no-store",
      });
      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          message: "Granola rejected the API key. Create a new one in Granola and paste it here.",
          health_status: "down",
        };
      }
      if (!res.ok) {
        return {
          success: false,
          message: `Granola returned ${res.status}.`,
          health_status: "down",
        };
      }
      return {
        success: true,
        message: "Granola is connected. Browning can read meeting notes.",
        health_status: "healthy",
      };
    } catch (error) {
      return failed(error, "Granola verification failed.");
    }
  }

  if (serviceName === "firecrawl") {
    let firecrawlKey = stringCredential(credentials.api_key);
    if (!firecrawlKey) {
      try {
        const publicDb = createPublicServiceRoleClient();
        const { data } = await publicDb
          .from("service_connections")
          .select("config")
          .eq("service_name", "firecrawl")
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        const cfg = (data?.config ?? {}) as { access_token?: string };
        firecrawlKey = cfg.access_token?.trim() || undefined;
      } catch {
        // ignore
      }
    }
    firecrawlKey = firecrawlKey || process.env.FIRECRAWL_API_KEY?.trim() || undefined;
    if (!firecrawlKey) {
      return {
        success: false,
        message: "Paste a Firecrawl API key (or set FIRECRAWL_API_KEY on Vercel).",
        health_status: "down",
      };
    }
    try {
      const { firecrawlSearch } = await import("@/lib/integrations/firecrawl");
      const hits = await firecrawlSearch("Condé Nast official website", {
        limit: 3,
        apiKey: firecrawlKey,
      });
      const top = hits[0]?.url ?? null;
      return {
        success: true,
        message: top
          ? `Firecrawl search works. Sample hit: ${top}`
          : "Firecrawl API key verified (search returned no web hits).",
        health_status: "healthy",
        metadata: { sample_url: top },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Firecrawl verification failed.";
      if (/401|403|unauthorized|forbidden/i.test(message)) {
        return {
          success: false,
          message:
            "Firecrawl rejected the API key. Check the key at firecrawl.dev, paste it here, then Test Connection.",
          health_status: "down",
        };
      }
      return failed(error, "Firecrawl verification failed.");
    }
  }

  if (serviceName === "beehiiv") {
    const pasted = stringCredential(credentials.api_key);
    const beehiivKey =
      pasted || (await resolveStoredApiKey("beehiiv", "BEEHIIV_API_KEY")) || undefined;
    if (!beehiivKey) {
      return {
        success: false,
        message:
          "Paste a beehiiv API key from app.beehiiv.com → Settings → Workspace → API.",
        health_status: "down",
      };
    }
    try {
      const { BEEHIIV_PUBLICATION_ID } = await import("@/lib/site-traffic/newsletter");
      const res = await fetch(
        `https://api.beehiiv.com/v2/publications/${BEEHIIV_PUBLICATION_ID}`,
        {
          headers: { Authorization: `Bearer ${beehiivKey}`, Accept: "application/json" },
          cache: "no-store",
        }
      );
      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          message: "beehiiv rejected the API key. Create a new one and paste it here.",
          health_status: "down",
        };
      }
      if (!res.ok) {
        return {
          success: false,
          message: `beehiiv returned ${res.status}.`,
          health_status: "down",
        };
      }
      const json = (await res.json()) as { data?: { name?: string } };
      const name = json.data?.name;
      return {
        success: true,
        message: name ? `beehiiv is connected to ${name}.` : "beehiiv API key verified.",
        account_name: name,
        health_status: "healthy",
      };
    } catch (error) {
      return failed(error, "beehiiv verification failed.");
    }
  }

  if (serviceName === "apollo") {
    const pasted = stringCredential(credentials.api_key);
    const apolloKey =
      pasted || (await resolveStoredApiKey("apollo", "APOLLO_API_KEY")) || undefined;
    if (!apolloKey) {
      return {
        success: false,
        message: "Paste an Apollo API key from Apollo → Settings → Integrations → API.",
        health_status: "down",
      };
    }
    try {
      const res = await fetch("https://api.apollo.io/api/v1/auth/health", {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-cache",
          "x-api-key": apolloKey,
        },
        cache: "no-store",
      });
      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          message: "Apollo rejected the API key. Create a new one and paste it here.",
          health_status: "down",
        };
      }
      if (!res.ok) {
        return {
          success: false,
          message: `Apollo returned ${res.status}.`,
          health_status: "down",
        };
      }
      const json = (await res.json()) as { healthy?: boolean; is_logged_in?: boolean };
      if (json.healthy !== true || json.is_logged_in !== true) {
        return {
          success: false,
          message: "Apollo did not accept the API key. Check for extra spaces and paste it again.",
          health_status: "down",
        };
      }
      return {
        success: true,
        message:
          "Apollo API key verified. Apollo still cannot list the companies that visited the site.",
        health_status: "healthy",
      };
    } catch (error) {
      return failed(error, "Apollo verification failed.");
    }
  }

  if (serviceName === "vercel_analytics") {
    const pasted = stringCredential(credentials.api_key);
    const token =
      pasted || (await resolveStoredApiKey("vercel_analytics", "VERCEL_ANALYTICS_TOKEN")) || undefined;
    if (!token) {
      return {
        success: false,
        message: "Paste the Vercel Web Analytics token in Settings.",
        health_status: "down",
      };
    }
    try {
      const { collectedSites, VERCEL_ANALYTICS_TEAM_ID } = await import("@/lib/site-traffic/sites");
      const site = collectedSites()[0];
      const params = new URLSearchParams({
        teamId: VERCEL_ANALYTICS_TEAM_ID,
        projectId: site.projectId,
        since: "2026-12-15",
        until: "2026-12-15",
      });
      const res = await fetch(
        `https://api.vercel.com/v1/query/web-analytics/visits/count?${params.toString()}`,
        { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }
      );
      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          message: "Vercel rejected the Web Analytics token. Create a Kuperman Ventures token and paste it here.",
          health_status: "down",
        };
      }
      if (!res.ok) {
        return {
          success: false,
          message: `Vercel Web Analytics returned ${res.status}.`,
          health_status: "down",
        };
      }
      return {
        success: true,
        message: "Vercel Web Analytics token verified.",
        health_status: "healthy",
      };
    } catch (error) {
      return failed(error, "Vercel Web Analytics verification failed.");
    }
  }

  if (serviceName === "instantly") {
    if (!key) {
      return { success: false, message: "API key is required.", health_status: "down" };
    }
    return basicBearerCheck("https://api.instantly.ai/api/v2/accounts", key, "Instantly", {
      paused_warning: "Instantly automation is currently PAUSED if campaigns report paused status.",
    });
  }

  if (serviceName === "taplio") {
    return {
      success: true,
      message: "Taplio key saved. Live verification endpoint is not enabled in this MVP.",
      health_status: "degraded",
    };
  }

  if (serviceName === "leaddelta") {
    let leadDeltaKey = stringCredential(credentials.api_key);
    if (!leadDeltaKey) {
      try {
        const publicDb = createPublicServiceRoleClient();
        const { data } = await publicDb
          .from("service_connections")
          .select("config")
          .eq("service_name", "leaddelta")
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        const cfg = (data?.config ?? {}) as { access_token?: string };
        leadDeltaKey = cfg.access_token?.trim() || undefined;
      } catch {
        // ignore
      }
    }
    if (!leadDeltaKey) leadDeltaKey = process.env.LEADDELTA_API_KEY?.trim() || undefined;
    if (!leadDeltaKey) {
      return {
        success: false,
        message: "Paste a LeadDelta API key from Integrations → API Key.",
        health_status: "down",
      };
    }
    const { verifyLeadDeltaKey } = await import("@/lib/integrations/leaddelta");
    const verified = await verifyLeadDeltaKey(leadDeltaKey);
    if (!verified.ok) {
      return {
        success: false,
        message: verified.error,
        health_status: "down",
      };
    }
    return {
      success: true,
      message:
        "LeadDelta connected. Contact photos can load from LinkedIn profile URLs.",
      health_status: "healthy",
    };
  }

  if (serviceName === "jasonos_mcp") {
    let token = stringCredential(credentials.api_key);
    if (!token) {
      try {
        const publicDb = createPublicServiceRoleClient();
        const { data } = await publicDb
          .from("service_connections")
          .select("config")
          .eq("service_name", "jasonos_mcp")
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        const cfg = (data?.config ?? {}) as { access_token?: string; access_token_hash?: string };
        token = cfg.access_token?.trim() || cfg.access_token_hash?.trim() || undefined;
      } catch {
        // ignore
      }
    }
    token = token || process.env.JASONOS_MCP_TOKEN?.trim() || undefined;
    if (!token) {
      return {
        success: false,
        message: "No password yet. Click Configure, Generate password, then Save.",
        health_status: "down",
      };
    }
    return {
      success: true,
      message:
        "Password saved. Paste it into Cursor MCP, or into Claude when the login page asks.",
      health_status: "healthy",
    };
  }

  return { success: true, message: "Connection metadata saved.", health_status: "unknown" };
}

export async function saveServiceConnection(input: z.infer<typeof SaveConnectionSchema>) {
  const { supabase, userId } = await getUserContext();
  const service = getServiceDefinition(input.service_name);
  if (!service) throw new Error("unknown_service");

  const now = new Date().toISOString();

  if (input.disconnect) {
    if (service.name === "wispr") {
      const { clearWisprTokens } = await import("@/lib/integrations/wispr-oauth");
      await clearWisprTokens(userId);
      return { status: "not_configured" as ServiceStatus, message: "Disconnected." };
    }
    const { error } = await supabase.from("service_connections").upsert(
      {
        user_id: userId,
        service_name: service.name,
        status: "not_configured",
        connection_type: service.connectionType,
        config: {},
        api_key_masked: null,
        connected_at: null,
        last_health_check: now,
        health_status: "unknown",
        health_details: "Disconnected from Settings.",
        error_message: null,
        updated_at: now,
      },
      { onConflict: "user_id,service_name" }
    );
    if (error) throw new Error(error.message);
    return { status: "not_configured" as ServiceStatus, message: "Disconnected." };
  }

  // Wispr connects via /api/auth/wispr (OAuth). Saving here just re-tests.
  if (service.name === "wispr") {
    const test = await testServiceConnection(service.name, {});
    return {
      status: (test.status ?? (test.success ? "connected" : "not_configured")) as ServiceStatus,
      message: test.message,
      account_name: test.account_name,
      health_status: test.health_status,
    };
  }

  const credentials = input.credentials ?? {};
  const test = await testServiceConnection(service.name, credentials);
  const key = stringCredential(credentials.api_key);
  let safeConfig = sanitizeConfig(credentials, service.name);

  // Keep prior secrets / tunnel URL when the form omits them. Especially
  // important for Beeper: pasting a new token used to wipe base_url because
  // the Configure form starts with an empty tunnel field.
  if (
    service.name === "beeper" ||
    service.name === "jasonos_mcp" ||
    service.name === "firecrawl" ||
    service.name === "granola" ||
    service.name === "leaddelta" ||
    service.name === "icloud_calendar" ||
    service.name === "prioritize" ||
    service.name === "beehiiv" ||
    service.name === "apollo" ||
    service.name === "vercel_analytics"
  ) {
    const { data: existing } = await supabase
      .from("service_connections")
      .select("config")
      .eq("user_id", userId)
      .eq("service_name", service.name)
      .maybeSingle();
    const prev = (existing?.config ?? {}) as {
      access_token?: string;
      access_token_hash?: string;
      base_url?: string;
      apple_id?: string;
    };
    safeConfig = {
      ...prev,
      ...safeConfig,
    };
    if (service.name === "jasonos_mcp" && safeConfig.access_token_hash) {
      delete safeConfig.access_token;
    }
  }

  const { error } = await supabase.from("service_connections").upsert(
    {
      user_id: userId,
      service_name: service.name,
      status: test.success ? "connected" : "error",
      enabled: true,
      connection_type: service.connectionType,
      config: safeConfig,
      api_key_masked: key ? maskSecret(key) : undefined,
      connected_at: test.success ? now : null,
      last_health_check: now,
      health_status: test.health_status,
      health_details: test.message,
      error_message: test.success ? null : test.message,
      updated_at: now,
    },
    { onConflict: "user_id,service_name" }
  );
  if (error) throw new Error(error.message);

  return {
    status: test.success ? "connected" : "error",
    message: test.message,
    api_key_masked: key ? maskSecret(key) : undefined,
    account_name: test.account_name,
    health_status: test.health_status,
  };
}

/**
 * Persist a Test Connection / health-check outcome without wiping config.
 * Clears sticky error_message on success so the Settings badge updates.
 */
export async function persistConnectionHealth(
  serviceName: string,
  result: ConnectionTestResult
) {
  const { supabase, userId } = await getUserContext();
  const service = getServiceDefinition(serviceName);
  if (!service) return;
  const now = new Date().toISOString();
  const status = statusFromConnectionCheck(service, result);
  const { error } = await supabase.from("service_connections").upsert(
    {
      user_id: userId,
      service_name: service.name,
      status,
      connection_type: service.connectionType,
      last_health_check: now,
      health_status: result.health_status,
      health_details: result.message,
      error_message: result.success ? null : result.message,
      connected_at: result.success ? now : null,
      updated_at: now,
    },
    { onConflict: "user_id,service_name" }
  );
  if (error) throw new Error(error.message);
}

export interface ConnectionCheckSummary {
  total: number;
  checked: number;
  skipped: number;
  connected: number;
  healthy: number;
  degraded: number;
  down: number;
  checked_at: string;
  problems: string[];
}

/** Live-check every Settings connection and stamp Last checked. Sync and Check All both use this. */
export async function checkConnectionsOnSync(): Promise<ConnectionCheckSummary> {
  const { revalidatePath } = await import("next/cache");
  const { resolveJasonosOwnerUserId } = await import("@/lib/integrations/owner");
  const userId = await resolveJasonosOwnerUserId();
  if (!userId) {
    throw new Error("No JasonOS owner to store connection checks.");
  }
  const supabase = createPublicServiceRoleClient();
  const { data: enabledRows } = await supabase
    .from("service_connections")
    .select("service_name, enabled")
    .eq("user_id", userId);
  const enabledByName = new Map(
    ((enabledRows ?? []) as Array<{ service_name: string; enabled: boolean | null }>).map(
      (row) => [row.service_name, isServiceConnectionEnabled(row)]
    )
  );
  const now = new Date().toISOString();
  const checked = await Promise.all(
    SERVICE_DEFINITIONS.map(async (service) => {
      const enabled = enabledByName.get(service.name) ?? true;
      if (!enabled) {
        const { error } = await supabase.from("service_connections").upsert(
          {
            user_id: userId,
            service_name: service.name,
            status: "disabled",
            enabled: false,
            connection_type: service.connectionType,
            last_health_check: now,
            health_status: "unknown",
            health_details: "Off — skipped on Sync.",
            error_message: null,
            updated_at: now,
          },
          { onConflict: "user_id,service_name" }
        );
        if (error) throw new Error(error.message);
        return {
          label: service.label,
          skipped: true as const,
          result: {
            success: true,
            message: "Off — skipped on Sync.",
            health_status: "unknown" as HealthStatus,
            status: "disabled" as ServiceStatus,
          },
        };
      }

      const result = await testServiceConnection(service.name).catch((error) =>
        failed(error, `${service.label} health check failed.`)
      );
      const status = statusFromConnectionCheck(service, result, { enabled: true });
      const { error } = await supabase.from("service_connections").upsert(
        {
          user_id: userId,
          service_name: service.name,
          status,
          enabled: true,
          connection_type: service.connectionType,
          last_health_check: now,
          health_status: result.health_status,
          health_details: result.message,
          error_message: result.success ? null : result.message,
          updated_at: now,
        },
        { onConflict: "user_id,service_name" }
      );
      if (error) throw new Error(error.message);
      return { label: service.label, skipped: false as const, result };
    })
  );

  revalidatePath("/settings");

  const probed = checked.filter((row) => !row.skipped);
  const problems = probed
    .filter((row) => !row.result.success || row.result.health_status === "down")
    .map((row) => `${row.label}: ${row.result.message}`);

  return {
    total: checked.length,
    checked: probed.length,
    skipped: checked.length - probed.length,
    connected: probed.filter((row) => row.result.success).length,
    healthy: probed.filter((row) => row.result.health_status === "healthy").length,
    degraded: probed.filter((row) => row.result.health_status === "degraded").length,
    down: probed.filter((row) => row.result.health_status === "down").length,
    checked_at: now,
    problems,
  };
}

/** Turn a connection on or off. Off connections keep their keys but are skipped on Sync. */
export async function setServiceEnabled(
  input: z.infer<typeof SetServiceEnabledSchema>
) {
  const { supabase, userId } = await getUserContext();
  const service = getServiceDefinition(input.service_name);
  if (!service) throw new Error("Unknown service");
  const now = new Date().toISOString();

  if (!input.enabled) {
    const { data: existing } = await supabase
      .from("service_connections")
      .select("config, api_key_masked, connected_at, connection_type")
      .eq("user_id", userId)
      .eq("service_name", service.name)
      .maybeSingle();
    const { error } = await supabase.from("service_connections").upsert(
      {
        user_id: userId,
        service_name: service.name,
        status: "disabled",
        enabled: false,
        connection_type: existing?.connection_type ?? service.connectionType,
        config: existing?.config ?? {},
        api_key_masked: existing?.api_key_masked ?? null,
        connected_at: existing?.connected_at ?? null,
        last_health_check: now,
        health_status: "unknown",
        health_details: "Off — skipped on Sync.",
        error_message: null,
        updated_at: now,
      },
      { onConflict: "user_id,service_name" }
    );
    if (error) throw new Error(error.message);
    return {
      enabled: false,
      status: "disabled" as ServiceStatus,
      health_status: "unknown" as HealthStatus,
      message: "Turned off. Sync will skip this connection.",
    };
  }

  const result = await testServiceConnection(service.name).catch((error) =>
    failed(error, `${service.label} health check failed.`)
  );
  const status = statusFromConnectionCheck(service, result, { enabled: true });
  const { data: existing } = await supabase
    .from("service_connections")
    .select("config, api_key_masked, connected_at, connection_type")
    .eq("user_id", userId)
    .eq("service_name", service.name)
    .maybeSingle();
  const { error } = await supabase.from("service_connections").upsert(
    {
      user_id: userId,
      service_name: service.name,
      status,
      enabled: true,
      connection_type: existing?.connection_type ?? service.connectionType,
      config: existing?.config ?? {},
      api_key_masked: existing?.api_key_masked ?? null,
      connected_at: result.success
        ? (existing?.connected_at ?? now)
        : (existing?.connected_at ?? null),
      last_health_check: now,
      health_status: result.health_status,
      health_details: result.message,
      error_message: result.success ? null : result.message,
      updated_at: now,
    },
    { onConflict: "user_id,service_name" }
  );
  if (error) throw new Error(error.message);
  return {
    enabled: true,
    status,
    health_status: result.health_status,
    message: result.message,
  };
}

export async function healthCheckAll() {
  await requireJasonosUser();
  return checkConnectionsOnSync();
}

export async function saveMeetingFollowupPrompt(
  input: z.infer<typeof SaveMeetingFollowupPromptSchema>
) {
  const { supabase, userId } = await getUserContext();
  const stored = input.reset
    ? null
    : normalizeMeetingFollowupPrompt(input.prompt);
  const { error } = await supabase.from("user_preferences").upsert(
    {
      user_id: userId,
      meeting_followup_prompt: stored,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" }
  );
  if (error) throw new Error(error.message);
  return {
    prompt: resolveMeetingFollowupPrompt(stored),
    custom: Boolean(stored),
    defaultPrompt: DEFAULT_MEETING_FOLLOWUP_PROMPT,
  };
}

export async function saveRelationshipBriefPrompt(
  input: z.infer<typeof SaveRelationshipBriefPromptSchema>
) {
  const { supabase, userId } = await getUserContext();
  const unknown = input.reset ? [] : unknownBriefVariables(input.prompt);
  if (unknown.length) {
    throw new Error(`Unknown variables: ${unknown.map((n) => `{{${n}}}`).join(", ")}`);
  }
  const { data: current } = await supabase
    .from("user_preferences")
    .select("relationship_brief_prompt_version")
    .eq("user_id", userId)
    .maybeSingle();
  const nextVersion =
    (Number((current as { relationship_brief_prompt_version?: number } | null)
      ?.relationship_brief_prompt_version) || 0) + 1;
  const stored = input.reset
    ? null
    : normalizeRelationshipBriefPrompt(input.prompt);
  const sections: BriefSectionFlags = input.sections
    ? parseBriefSections(input.sections)
    : { ...DEFAULT_BRIEF_SECTIONS };
  const now = new Date().toISOString();
  const { error } = await supabase.from("user_preferences").upsert(
    {
      user_id: userId,
      relationship_brief_prompt: stored,
      relationship_brief_prompt_version: nextVersion,
      relationship_brief_sections: sections,
      relationship_brief_prompt_updated_at: now,
      updated_at: now,
    },
    { onConflict: "user_id" }
  );
  if (error) throw new Error(error.message);
  return {
    prompt: resolveRelationshipBriefPrompt(stored),
    custom: Boolean(stored),
    defaultPrompt: DEFAULT_RELATIONSHIP_BRIEF_PROMPT,
    version: nextVersion,
    sections,
    updatedAt: now,
  };
}

export async function saveAboutJason(input: z.infer<typeof SaveAboutJasonSchema>) {
  const { supabase, userId } = await getUserContext();
  const { normalizeAboutJason } = await import("@/lib/outreach/about-jason");
  const stored = normalizeAboutJason(input.aboutJason);
  const { error } = await supabase.from("user_preferences").upsert(
    {
      user_id: userId,
      about_jason: stored,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" }
  );
  if (error) throw new Error(error.message);
  return { aboutJason: stored ?? "" };
}

function sanitizeConfig(credentials: Record<string, string | number | boolean>, serviceName: string) {
  if (serviceName === "dispatch") {
    return {
      enabled: credentials.enabled === true || credentials.enabled === "true",
      polling_interval_minutes: Number(credentials.polling_interval_minutes ?? 2),
    };
  }
  if (serviceName === "beeper" || serviceName === "prioritize") {
    const out: Record<string, string> = {};
    const base = stringCredential(credentials.base_url)?.replace(/\/$/, "");
    if (base) out.base_url = base;
    // Persist the Desktop API token so Sync uses what Settings saved
    // (not only BEEPER_ACCESS_TOKEN on Vercel).
    // Prioritize: same pattern for import secret + optional base URL.
    const token = stringCredential(credentials.api_key);
    if (token) out.access_token = token;
    return out;
  }
  if (serviceName === "jasonos_mcp") {
    const out: Record<string, string> = {};
    const token = stringCredential(credentials.api_key);
    if (token) out.access_token_hash = hashMcpToken(token);
    return out;
  }
  if (
    serviceName === "firecrawl" ||
    serviceName === "granola" ||
    serviceName === "leaddelta" ||
    serviceName === "beehiiv" ||
    serviceName === "apollo" ||
    serviceName === "vercel_analytics"
  ) {
    const out: Record<string, string> = {};
    const token = stringCredential(credentials.api_key);
    if (token) out.access_token = token;
    return out;
  }
  if (serviceName === "icloud_calendar") {
    const out: Record<string, string> = {};
    const appleId = stringCredential(credentials.apple_id);
    const token = stringCredential(credentials.api_key);
    if (appleId) out.apple_id = appleId;
    if (token) out.access_token = token;
    return out;
  }
  const rest = { ...credentials };
  delete rest.api_key;
  return rest;
}

async function beeperGet(
  base: string,
  path: string,
  token: string,
  timeoutMs: number
): Promise<Response> {
  const remote = !isLocalBeeperBase(base);
  const retries = remote ? 1 : 0;
  const attempt = async (): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(`${base}${path}`, {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
        cache: "no-store",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };
  let lastErr: unknown;
  for (let tryIndex = 0; tryIndex <= retries; tryIndex += 1) {
    try {
      return await attempt();
    } catch (err) {
      lastErr = err;
      const timedOut = err instanceof Error && err.name === "AbortError";
      if (timedOut && tryIndex < retries) continue;
      throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Beeper request failed.");
}

async function fetchJsonApi(base: string, path: string, key: string, label: string) {
  try {
    const res = await fetch(`${base}${path}`, {
      headers: { Accept: "application/vnd.api+json", Authorization: `Bearer ${key}` },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`${label} returned ${res.status}`);
    const json = (await res.json()) as { data?: { attributes?: { name?: string } } | Array<{ attributes?: { name?: string } }> };
    const first = Array.isArray(json.data) ? json.data[0] : json.data;
    return {
      success: true,
      message: `${label} API key verified.`,
      account_name: first?.attributes?.name,
      health_status: "healthy" as const,
    };
  } catch (error) {
    return failed(error, `${label} verification failed.`);
  }
}

async function fetchHubSpot(key: string) {
  try {
    const res = await fetch("https://api.hubapi.com/account-info/v3/details", {
      headers: { Authorization: `Bearer ${key}` },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`HubSpot returned ${res.status}`);
    const json = (await res.json()) as { portalId?: number; accountName?: string };
    return {
      success: true,
      message: "HubSpot private app token verified.",
      account_name: json.accountName ?? (json.portalId ? `Portal ${json.portalId}` : undefined),
      health_status: "healthy" as const,
      metadata: { portal_id: json.portalId },
    };
  } catch (error) {
    return failed(error, "HubSpot verification failed.");
  }
}

async function basicBearerCheck(
  url: string,
  key: string,
  label: string,
  metadata?: Record<string, unknown>
) {
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${key}` },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`${label} returned ${res.status}`);
    return {
      success: true,
      message: `${label} API key verified.`,
      health_status: "healthy" as const,
      metadata,
    };
  } catch (error) {
    return failed(error, `${label} verification failed.`);
  }
}

function failed(error: unknown, fallback: string): ConnectionTestResult {
  return {
    success: false,
    message: error instanceof Error ? error.message : fallback,
    health_status: "down",
  };
}

function stringCredential(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
