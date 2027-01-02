"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Clock, ExternalLink, Target, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { setJobOpportunityStatus } from "@/lib/server-actions/job-opportunities";
import type {
  JobAlertsView,
  JobOpportunity,
  JobOpportunityStatus,
} from "@/lib/data/job-alerts-types";

function formatDate(ymd: string): string {
  const d = new Date(/T/.test(ymd) ? ymd : `${ymd}T12:00:00Z`);
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "America/New_York",
  });
}

function linkedInSearchUrl(company: string): string {
  const keywords = encodeURIComponent(company);
  return `https://www.linkedin.com/search/results/people/?keywords=${keywords}&network=%5B%22F%22%2C%22S%22%5D`;
}

function OpportunityRow({
  job,
  view,
  pending,
  onStatus,
}: {
  job: JobOpportunity;
  view: JobAlertsView;
  pending: boolean;
  onStatus: (
    id: string,
    status: JobOpportunityStatus,
    label: string
  ) => void;
}) {
  const href = job.url;
  const label = [job.company, job.title].filter(Boolean).join(" — ") || job.title;
  const muted = [job.location, job.compensation].filter(Boolean).join(" · ");

  const titleNode = href ? (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-rung-3 underline decoration-[var(--jos-line)] underline-offset-2 hover:text-rung-3"
    >
      {job.title}
      <ExternalLink className="ml-1 inline h-3.5 w-3.5 opacity-70" />
    </a>
  ) : (
    <span className="text-foreground/90">{job.title}</span>
  );

  const actions =
    view === "new" || view === "all" ? (
      <>
        <button
          type="button"
          disabled={pending}
          onClick={() => onStatus(job.id, "pursuing", label)}
          className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] font-medium text-foreground/80 hover:bg-muted disabled:opacity-40"
        >
          <Target className="h-3 w-3" />
          Pursue
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => onStatus(job.id, "snoozed", label)}
          className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] font-medium text-foreground/80 hover:bg-muted disabled:opacity-40"
        >
          <Clock className="h-3 w-3" />
          Snooze 7 days
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => onStatus(job.id, "passed", label)}
          className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] font-medium text-foreground/80 hover:bg-muted disabled:opacity-40"
        >
          <X className="h-3 w-3" />
          Pass
        </button>
      </>
    ) : view === "pursuing" ? (
      <>
        <button
          type="button"
          disabled={pending}
          onClick={() => onStatus(job.id, "new", label)}
          className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] font-medium text-foreground/80 hover:bg-muted disabled:opacity-40"
        >
          <Undo2 className="h-3 w-3" />
          Back to New
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => onStatus(job.id, "passed", label)}
          className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] font-medium text-foreground/80 hover:bg-muted disabled:opacity-40"
        >
          <X className="h-3 w-3" />
          Pass
        </button>
      </>
    ) : (
      <button
        type="button"
        disabled={pending}
        onClick={() => onStatus(job.id, "new", label)}
        className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] font-medium text-foreground/80 hover:bg-muted disabled:opacity-40"
      >
        <Undo2 className="h-3 w-3" />
        Restore
      </button>
    );

  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0 flex-1 space-y-0.5">
          {job.company ? (
            <p className="text-sm font-semibold leading-snug text-foreground">
              {job.company}
            </p>
          ) : null}
          <p className="text-sm leading-snug text-foreground/90">{titleNode}</p>
          {muted ? (
            <p className="text-xs text-muted-foreground">{muted}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {formatDate(job.briefDate)}
          </span>
          <div className="flex flex-wrap items-center gap-0.5">{actions}</div>
        </div>
      </div>

      {view === "pursuing" && job.company ? (
        <div className="space-y-1 border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
          {job.people.length > 0 ? (
            <div>
              <p className="font-medium text-foreground/80">
                People at {job.company}:
              </p>
              <ul className="mt-0.5 space-y-0.5">
                {job.people.map((person) => (
                  <li key={person.id}>
                    <a
                      href={`/outreach/people?id=${person.id}`}
                      className="text-rung-3 underline decoration-[var(--jos-line)] underline-offset-2"
                    >
                      {person.name}
                    </a>
                    {person.title ? ` — ${person.title}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <a
            href={linkedInSearchUrl(job.company)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-rung-3 underline decoration-[var(--jos-line)] underline-offset-2"
          >
            Search LinkedIn connections at {job.company}
            <ExternalLink className="h-3 w-3 opacity-70" />
          </a>
        </div>
      ) : null}
    </li>
  );
}

export function OpportunityList({
  jobs,
  view,
}: {
  jobs: JobOpportunity[];
  view: JobAlertsView;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const visible = jobs.filter((job) => !hidden.has(job.id));

  const onStatus = (
    id: string,
    status: JobOpportunityStatus,
    title: string
  ) => {
    setHidden((prev) => new Set([...prev, id]));
    startTransition(async () => {
      const res = await setJobOpportunityStatus(id, status);
      if (!res.ok) {
        setHidden((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        toast.error(res.error);
        return;
      }
      const message =
        status === "pursuing"
          ? `Pursuing “${title.slice(0, 80)}”`
          : status === "snoozed"
            ? `Snoozed “${title.slice(0, 80)}”`
            : status === "passed"
              ? `Passed on “${title.slice(0, 80)}”`
              : `Restored “${title.slice(0, 80)}”`;
      toast.success(message);
      router.refresh();
    });
  };

  if (visible.length === 0) {
    return (
      <p className="px-4 py-8 text-center text-xs text-muted-foreground">
        No listings left on this page.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-border">
      {visible.map((job) => (
        <OpportunityRow
          key={job.id}
          job={job}
          view={view}
          pending={pending}
          onStatus={onStatus}
        />
      ))}
    </ul>
  );
}
