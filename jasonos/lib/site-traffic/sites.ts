/** Kuperman Ventures sites read by the Vercel Web Analytics sync. */

export const VERCEL_ANALYTICS_TEAM_ID = "team_uFyCOeOfVhFupRzUagQzCYiI";

export const SITE_IDS = ["ka", "book", "refactor", "toolbox", "college"] as const;

export type SiteId = (typeof SITE_IDS)[number];

export type TrafficSite = {
  id: SiteId;
  label: string;
  host: string;
  /** Null when the site is on the dashboard but visitors are not collected yet. */
  projectId: string | null;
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
    filter: "not startswith(route,'/book')",
    conversions: true,
    waiting: null,
    note: null,
  },
  {
    id: "book",
    label: "The AI Architect Book",
    host: "theaiarchitectbook.com",
    projectId: "prj_fAAZE7MpwJqFD6P51ZswYK1n18jW",
    filter: "startswith(route,'/book')",
    conversions: true,
    waiting: null,
    note: null,
  },
  {
    id: "refactor",
    label: "Refactor Sprint",
    host: "refactorsprint.com",
    projectId: "prj_yvadst9QsfxC5BQS5QoorfCIL50P",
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

export function isSiteId(value: string | undefined): value is SiteId {
  return SITE_IDS.some((id) => id === value);
}
