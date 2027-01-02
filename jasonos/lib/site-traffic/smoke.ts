import "server-only";

import { easternDayBounds } from "@/lib/dates";
import { SYNC_DAYS, recentDays, type TrafficRow } from "@/lib/site-traffic/rows";
import { readSmokeRun, smokeRowsFromRuns, type SmokeRun } from "@/lib/site-traffic/smoke-rows";

type SmokeConfig = {
  access_token?: string;
  supabase_url?: string;
};

export async function fetchSmokeRows(today: string): Promise<{ rows: TrafficRow[]; error?: string }> {
  const creds = await smokeCredentials();
  if (!creds) {
    return { rows: [], error: "The Agency ToolBox smoke-test log is not connected." };
  }
  const days = recentDays(today, SYNC_DAYS);
  const since = easternDayBounds(days[0]).start.toISOString();
  const until = easternDayBounds(days[days.length - 1]).end.toISOString();
  const url = new URL("/rest/v1/gtm_event_log", creds.url);
  url.searchParams.set("select", "created_at,metadata");
  url.searchParams.set("event_name", "eq.smoke-test:run");
  url.searchParams.set("created_at", `gte.${since}`);
  url.searchParams.append("created_at", `lte.${until}`);
  url.searchParams.set("order", "created_at.asc");
  url.searchParams.set("limit", "200");

  const response = await fetch(url, {
    headers: {
      apikey: creds.key,
      Authorization: `Bearer ${creds.key}`,
    },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.text();
  if (!response.ok) {
    return { rows: [], error: `The smoke-test log returned ${response.status}.` };
  }
  let parsed: unknown;
  try {
    parsed = body ? JSON.parse(body) : [];
  } catch {
    return { rows: [], error: "The smoke-test log returned a body that was not JSON." };
  }
  if (!Array.isArray(parsed)) {
    return { rows: [], error: "The smoke-test log returned an unexpected shape." };
  }
  const runs = parsed
    .map((row) =>
      row && typeof row === "object"
        ? readSmokeRun(row as { created_at?: unknown; metadata?: unknown })
        : null
    )
    .filter((run): run is SmokeRun => run != null);
  return { rows: smokeRowsFromRuns(runs, today) };
}

async function smokeCredentials(): Promise<{ url: string; key: string } | null> {
  const stored = await storedSmokeConfig();
  const url = stored?.supabase_url?.trim() || process.env.GTMTOOLS_SUPABASE_URL?.trim() || "";
  const key =
    stored?.access_token?.trim() || process.env.GTMTOOLS_SUPABASE_SERVICE_ROLE_KEY?.trim() || "";
  if (!url || !key) return null;
  return { url: url.replace(/\/$/, ""), key };
}

async function storedSmokeConfig(): Promise<SmokeConfig | null> {
  try {
    const { createPublicServiceRoleClient } = await import("@/lib/supabase/server");
    const sb = createPublicServiceRoleClient();
    const { data } = await sb
      .from("service_connections")
      .select("status, config, updated_at")
      .eq("service_name", "gtmtools_smoke")
      .order("updated_at", { ascending: false });
    const rows = (data ?? []) as Array<{ status?: string | null; config?: SmokeConfig | null }>;
    const connected = rows.find(
      (row) => row.status === "connected" && row.config?.access_token && row.config?.supabase_url
    );
    return connected?.config ?? rows.find((row) => row.config?.access_token)?.config ?? null;
  } catch {
    return null;
  }
}
