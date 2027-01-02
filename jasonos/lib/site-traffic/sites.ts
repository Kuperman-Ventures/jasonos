/** Kuperman Ventures sites on the traffic dashboard. */

export const VERCEL_ANALYTICS_TEAM_ID = "team_uFyCOeOfVhFupRzUagQzCYiI";

export const SITE_IDS = ["ka", "book", "refactor", "toolbox", "college"] as const;

export type SiteId = (typeof SITE_IDS)[number];

export type TrafficSource = "vercel" | "ga";

export type TrafficSite = {
  id: SiteId;
  label: string;
  host: string;
  /** Null when the site is on the dashboard but visitors are not collected yet. */
  projectId: string | null;
  /** Where the visit count comes from. */
  source: TrafficSource;
  /** GA4 measurement id. Null when this site is not read from Google Analytics. */
  measurementId: string | null;
  /** OData filter. Null means the whole project. */
  filter: string | null;
  /** Newsletter signups and worksheet downloads. Only the advisor site and the book. */
  conversions: boolean;
  /** Shown on the card when visitors are not collected yet. */
  waiting: string | null;
  /** Extra fact about the count, shown with the numbers. */
  note: string | null;
};

export const TRAFFIC_SITES: TrafficSite[] = [
  {
    id: "ka",
    label: "Kuperman Advisors",
    host: "kupermanadvisors.com",
    projectId: "prj_fAAZE7MpwJqFD6P51ZswYK1n18jW",
    source: "ga",
    measurementId: "G-19KREJ3FDK",
    filter: null,
    conversions: true,
    waiting: null,
    note: "Page views from Google Analytics. One page view is the visit. Collection started 16 Dec 2026.",
  },
  {
    id: "book",
    label: "The AI Architect Book",
    host: "theaiarchitectbook.com",
    projectId: "prj_fAAZE7MpwJqFD6P51ZswYK1n18jW",
    source: "ga",
    measurementId: "G-F466T1P0GG",
    filter: null,
    conversions: true,
    waiting: null,
    note: "QR scans of the printed code are ordinary homepage page views. The code is https://theaiarchitectbook.com/ with no campaign tag, so a scan cannot be told apart from someone who typed that address.",
  },
  {
    id: "refactor",
    label: "Refactor Sprint",
    host: "refactorsprint.com",
    projectId: "prj_yvadst9QsfxC5BQS5QoorfCIL50P",
    source: "vercel",
    measurementId: null,
    filter: null,
    conversions: false,
    waiting: null,
    note: null,
  },
  {
    id: "toolbox",
    label: "Agency ToolBox",
    host: "agencytoolbox.ai",
    projectId: "prj_FTXsfkGoGj7ZhXAkaemQaHxs3TkB",
    source: "vercel",
    measurementId: null,
    filter: null,
    conversions: false,
    waiting: null,
    note: "Includes gtmtools.io. Vercel counts that domain and agencytoolbox.ai as one project.",
  },
  {
    id: "college",
    label: "College Dashboard",
    host: "collegedashboard.co",
    projectId: "prj_DPjkVdGgMvP6tii9ffmbxhUGfhZK",
    source: "vercel",
    measurementId: null,
    filter: null,
    conversions: false,
    waiting: null,
    note: null,
  },
];

/** Icons served by JasonOS. Google's cache, and some of the live favicon files, were the wrong picture. */
const SITE_FAVICONS: Record<string, string> = {
  "kupermanadvisors.com": "/traffic-marks/ka.png",
  "theaiarchitectbook.com": "/traffic-marks/book.png",
  "refactorsprint.com": "/traffic-marks/refactor.png",
  "agencytoolbox.ai": "/traffic-marks/toolbox.png",
  "collegedashboard.co": "/traffic-marks/college.png",
  "beehiiv.com": "/traffic-marks/beehiiv.png",
  "apollo.io": "/traffic-marks/apollo.png",
};

export function siteFaviconUrl(host: string): string {
  const key = host.replace(/^www\./, "").toLowerCase();
  return SITE_FAVICONS[key] ?? `https://${key}/favicon.ico`;
}

export function collectedSites(): Array<TrafficSite & { projectId: string }> {
  return TRAFFIC_SITES.filter((site): site is TrafficSite & { projectId: string } => site.projectId != null);
}

/** Sites whose visit count still comes from Vercel Web Analytics. */
export function vercelVisitSites(): Array<TrafficSite & { projectId: string; source: "vercel" }> {
  return collectedSites().filter(
    (site): site is TrafficSite & { projectId: string; source: "vercel" } => site.source === "vercel"
  );
}

export function gaSites(): Array<TrafficSite & { measurementId: string; source: "ga" }> {
  return TRAFFIC_SITES.filter(
    (site): site is TrafficSite & { measurementId: string; source: "ga" } =>
      site.source === "ga" && Boolean(site.measurementId)
  );
}

export function isSiteId(value: string | undefined): value is SiteId {
  return SITE_IDS.some((id) => id === value);
}
