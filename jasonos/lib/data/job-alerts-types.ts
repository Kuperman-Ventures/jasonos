export type JobOpportunityStatus = "new" | "pursuing" | "snoozed" | "passed";

export type JobAlertsView = JobOpportunityStatus | "all";

export interface JobOpportunityPerson {
  id: string;
  name: string;
  title: string | null;
  linkedinUrl: string | null;
}

export interface JobOpportunity {
  id: string;
  briefDate: string; // YYYY-MM-DD first seen
  /** Role line without the URL, e.g. "Chief Marketing Officer — Ladders: up to $450K". */
  title: string;
  company: string | null;
  location: string | null;
  compensation: string | null;
  status: JobOpportunityStatus;
  snoozedUntil: string | null;
  /** Best click-through: job listing when resolved, else Gmail conversation. */
  url: string | null;
  /** Direct posting URL when extracted from the alert email. */
  jobUrl: string | null;
  /** Canonical Gmail conversation permalink (fallback). */
  gmailUrl: string | null;
  /** Keywords that match this opportunity (drives the New tab). */
  matchedKeywords: string[];
  /** Contacts at the listing company (pursuing view only). */
  people: JobOpportunityPerson[];
}
