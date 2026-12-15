/** Kuperman Ventures sites read by the Vercel Web Analytics sync. */

export const VERCEL_ANALYTICS_TEAM_ID = "team_uFyCOeOfVhFupRzUagQzCYiI";

export const SITE_IDS = ["ka", "book", "refactor"] as const;

export type SiteId = (typeof SITE_IDS)[number];

export type TrafficSite = {
  id: SiteId;
  label: string;
  host: string;
  projectId: string;
  /** OData filter. Null means the whole project. */
  filter: string | null;
};

export const TRAFFIC_SITES: TrafficSite[] = [
  {
    id: "ka",
    label: "Kuperman Advisors",
    host: "kupermanadvisors.com",
    projectId: "prj_fAAZE7MpwJqFD6P51ZswYK1n18jW",
    filter: "not startswith(route,'/book')",
  },
  {
    id: "book",
    label: "The AI Architect Book",
    host: "theaiarchitectbook.com",
    projectId: "prj_fAAZE7MpwJqFD6P51ZswYK1n18jW",
    filter: "startswith(route,'/book')",
  },
  {
    id: "refactor",
    label: "Refactor Sprint",
    host: "refactorsprint.com",
    projectId: "prj_yvadst9QsfxC5BQS5QoorfCIL50P",
    filter: null,
  },
];

export function isSiteId(value: string | undefined): value is SiteId {
  return SITE_IDS.some((id) => id === value);
}
