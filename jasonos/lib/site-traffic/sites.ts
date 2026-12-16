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

export function siteFaviconUrl(host: string, size = 64): string {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=${size}`;
}

export function collectedSites(): Array<TrafficSite & { projectId: string }> {
  return TRAFFIC_SITES.filter((site): site is TrafficSite & { projectId: string } => site.projectId != null);
}

export function isSiteId(value: string | undefined): value is SiteId {
  return SITE_IDS.some((id) => id === value);
}
