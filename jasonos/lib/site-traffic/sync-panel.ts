import { TRAFFIC_SITES } from "@/lib/site-traffic/sites";

export type TrafficPanelStatus = "done" | "failed" | "skipped";

export type TrafficPanelPatch = {
  id: string;
  status: TrafficPanelStatus;
  resultText: string;
};

type TrafficSourceResult = {
  source: string;
  ok?: boolean;
  upserted?: number;
  error?: string;
  note?: string;
  skipped?: string;
};

type TrafficSiteResult = {
  site: string;
  ok: boolean;
  rows?: number;
  error?: string;
  warning?: string;
};

export type TrafficSyncBody = {
  ok?: boolean;
  error?: string;
  sources?: TrafficSourceResult[];
  sites?: TrafficSiteResult[];
};

/** Rows the header Sync panel shows for the traffic pull. */
export function trafficPanelSteps(): Array<{ id: string; label: string; detail: string; host: string }> {
  return [
    ...TRAFFIC_SITES.map((site) => ({
      id: `traffic:${site.id}`,
      label: site.label,
      detail: site.host,
      host: site.host,
    })),
    {
      id: "traffic:beehiiv",
      label: "Lossless",
      detail: "beehiiv",
      host: "beehiiv.com",
    },
    {
      id: "traffic:apollo",
      label: "Apollo",
      detail: "Website watch list",
      host: "apollo.io",
    },
    {
      id: "traffic:smoke",
      label: "Smoke tests",
      detail: "Agency ToolBox",
      host: "agencytoolbox.ai",
    },
  ];
}

export function trafficSyncPatches(body: TrafficSyncBody | null, httpOk: boolean): TrafficPanelPatch[] {
  const sources = body?.sources ?? [];
  const siteRows = body?.sites ?? [];
  const vercel = sources.find((source) => source.source === "vercel");
  const ga = sources.find((source) => source.source === "ga");
  const fallback = !httpOk ? body?.error || "Sync failed" : "";

  const sitePatches = TRAFFIC_SITES.map((site) => {
    const row = siteRows.find((item) => item.site === site.id);
    if (row?.ok) {
      return {
        id: `traffic:${site.id}`,
        status: "done" as const,
        resultText: `${row.rows ?? 0} rows`,
      };
    }
    if (row?.error) {
      return { id: `traffic:${site.id}`, status: "failed" as const, resultText: shortTrafficError(row.error) };
    }
    const sourceError = site.source === "ga" ? ga?.error : vercel?.error;
    if (sourceError || fallback) {
      return {
        id: `traffic:${site.id}`,
        status: "failed" as const,
        resultText: shortTrafficError(sourceError || fallback),
      };
    }
    return { id: `traffic:${site.id}`, status: "done" as const, resultText: "Up to date" };
  });

  return [
    ...sitePatches,
    sourcePatch("traffic:beehiiv", sources.find((source) => source.source === "beehiiv"), httpOk, body?.error),
    sourcePatch("traffic:apollo", sources.find((source) => source.source === "apollo"), httpOk, body?.error),
    sourcePatch("traffic:smoke", sources.find((source) => source.source === "smoke"), httpOk, body?.error),
  ];
}

function sourcePatch(
  id: string,
  source: TrafficSourceResult | undefined,
  httpOk: boolean,
  error: string | undefined
): TrafficPanelPatch {
  if (!source) {
    return {
      id,
      status: httpOk ? "failed" : "failed",
      resultText: shortTrafficError(error || "No response"),
    };
  }
  if (source.skipped) {
    return { id, status: "skipped", resultText: shortTrafficError(source.skipped) };
  }
  if (source.error || source.ok === false) {
    return { id, status: "failed", resultText: shortTrafficError(source.error || "Failed") };
  }
  if (id === "traffic:apollo" && source.note) {
    return { id, status: "done", resultText: shortTrafficError(source.note) };
  }
  return {
    id,
    status: "done",
    resultText: `${source.upserted ?? 0} rows`,
  };
}

export function shortTrafficError(message: string): string {
  if (/paste the vercel/i.test(message)) return "Needs the Vercel token";
  if (/allow google analytics|reconnect advisors google/i.test(message)) return "Allow Google Analytics";
  if (/admin api is turned off|data api is turned off|has not been used/i.test(message)) {
    return "Turn on the Analytics APIs";
  }
  if (/no company list|missing one or more required|website visitors returned 400/i.test(message)) {
    return "No company list";
  }
  const clean = message.replace(/\s+/g, " ").trim();
  return clean.length > 42 ? `${clean.slice(0, 41)}…` : clean;
}
