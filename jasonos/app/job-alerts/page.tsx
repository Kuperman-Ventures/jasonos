import Link from "next/link";
import { AlertTriangle, Briefcase, CheckCircle2 } from "lucide-react";
import {
  getJobAlerts,
  type JobAlertsData,
  type JobAlertsView,
} from "@/lib/data/job-alerts";
import { KeywordCapsules } from "@/components/jasonos/job-alerts/keyword-capsules";
import { OpportunityList } from "@/components/jasonos/job-alerts/opportunity-list";
import { ScanNowButton } from "@/components/jasonos/job-alerts/scan-now-button";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Job Alerts · JasonOS" };

const VIEWS: { id: JobAlertsView; label: string }[] = [
  { id: "new", label: "New" },
  { id: "all", label: "All" },
  { id: "pursuing", label: "Pursuing" },
  { id: "snoozed", label: "Snoozed" },
  { id: "passed", label: "Passed" },
];

function formatDate(ymd: string): string {
  const d = new Date(/T/.test(ymd) ? ymd : `${ymd}T12:00:00Z`);
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "America/New_York",
  });
}

function formatScanTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return formatDate(iso);
  return d.toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/New_York",
  });
}

function LastSyncStatus({ data }: { data: JobAlertsData }) {
  if (!data.lastScanDate && !data.lastResult) return null;
  const result = data.lastResult;
  const failed = Boolean(data.harvestError) || result?.ok === false;
  const listed = result?.listed ?? 0;
  const scanned = result?.scanned ?? data.scannedBriefs;
  const inserted = result?.inserted ?? 0;
  const lookback = result?.lookbackDays ?? 30;
  const folder = data.folderName ?? result?.labelName ?? "Job Alerts";
  const mailbox = data.accountEmail ?? result?.accountEmail;
  const mailboxes = result?.mailboxes?.length ? result.mailboxes : null;

  return (
    <div
      className={
        failed
          ? "rounded-lg border border-[var(--jos-line)] bg-rung-2 px-4 py-3"
          : "rounded-lg border bg-card px-4 py-3"
      }
    >
      <div className="flex items-start gap-2">
        {failed ? (
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rung-ink" />
        ) : (
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-rung-ink" />
        )}
        <div className="min-w-0 text-[12px] leading-relaxed">
          <p className="font-medium text-foreground">
            {failed ? "Last sync failed" : "Last sync succeeded"}
            {data.lastScanDate ? ` · ${formatScanTime(data.lastScanDate)}` : ""}
          </p>
          {failed && data.harvestError ? (
            <p className="mt-1 text-rung-ink">{data.harvestError}</p>
          ) : (
            <>
              <p className="mt-1 text-muted-foreground">
                Read “{folder}”
                {mailbox ? ` on ${mailbox}` : ""}. {listed} email
                {listed === 1 ? "" : "s"} in the last {lookback} days · {scanned}{" "}
                scanned · {inserted} new listing{inserted === 1 ? "" : "s"}.
              </p>
              {mailboxes && mailboxes.length > 1 ? (
                <ul className="mt-1.5 space-y-0.5 text-muted-foreground">
                  {mailboxes.map((box) => (
                    <li key={`${box.accountEmail}-${box.labelName}`}>
                      {box.accountEmail}: “{box.labelName}” · {box.listed} email
                      {box.listed === 1 ? "" : "s"} · {box.inserted} new
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function emptyMessage(data: JobAlertsData): string {
  if (data.view === "new") {
    return "No matching listings in the last 30 days. Check All, or edit the roles you are tracking.";
  }
  if (data.lastResult?.ok) {
    return "Nothing in this tab right now.";
  }
  return "No listings harvested yet. Sync now to read the Gmail folder.";
}

export default async function JobAlertsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string | string[] }>;
}) {
  const params = await searchParams;
  const viewRaw = Array.isArray(params.view) ? params.view[0] : params.view;
  const data = await getJobAlerts(viewRaw);
  const withCompCount = data.opportunities.filter((o) => o.compensation).length;
  const listingCount = data.opportunities.filter((o) => o.jobUrl).length;
  const linkCount = data.opportunities.filter((o) => o.url).length;

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-6">
      <header className="flex items-start gap-3">
        <div className="mt-0.5 rounded-lg border bg-card p-2 text-rung-ink">
          <Briefcase className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-semibold tracking-tight">Job Alerts</h1>
            <div className="ml-auto">
              <ScanNowButton />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Listings pulled from your Gmail Job Alerts folder. Sync adds new
            ones; nothing drops off unless you delete it. Links open the job
            posting when we can extract it; otherwise the Gmail conversation.
          </p>
        </div>
      </header>

      {!data.configured ? (
        <div className="rounded-xl border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
          Connect Supabase to see job alerts.
        </div>
      ) : (
        <>
          <LastSyncStatus data={data} />
          {!data.gmailConnected ? (
            <p className="rounded-lg border px-4 py-2 text-[12px] text-muted-foreground">
              Connect personal Gmail in Settings so the harvest can read the
              folder.
            </p>
          ) : null}

          <section className="overflow-hidden rounded-xl border bg-card">
            <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <Briefcase className="h-4 w-4 text-rung-ink" />
                <h2 className="text-sm font-semibold tracking-tight text-foreground">
                  Opportunities
                </h2>
              </div>
              <span className="ml-auto rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                {data.opportunities.length}
                {withCompCount > 0 ? ` · ${withCompCount} with comp` : ""}
                {listingCount > 0 ? ` · ${listingCount} job links` : ""}
                {linkCount > 0 && linkCount !== listingCount
                  ? ` · ${linkCount - listingCount} Gmail`
                  : ""}
              </span>
            </div>

            <div className="flex flex-wrap gap-1 border-b px-3 py-2">
              {VIEWS.map((tab) => {
                const active = data.view === tab.id;
                const href =
                  tab.id === "new" ? "/job-alerts" : `/job-alerts?view=${tab.id}`;
                return (
                  <Link
                    key={tab.id}
                    href={href}
                    className={
                      active
                        ? "rounded-md bg-muted px-2.5 py-1 text-[11px] font-semibold text-foreground"
                        : "rounded-md px-2.5 py-1 text-[11px] font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                    }
                  >
                    {tab.label}
                    <span className="ml-1 tabular-nums text-muted-foreground">
                      {data.counts[tab.id]}
                    </span>
                  </Link>
                );
              })}
            </div>

            <p className="border-b px-4 py-1.5 text-[11px] text-muted-foreground">
              New shows listings from the last 30 days whose title matches a
              role you are tracking. All shows every listing from the last 30
              days.
            </p>
            {data.opportunities.length === 0 ? (
              <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
                <p className="text-xs text-muted-foreground">
                  {emptyMessage(data)}
                </p>
                {data.view === "new" || data.view === "all" ? (
                  <ScanNowButton prominent />
                ) : null}
              </div>
            ) : (
              <OpportunityList jobs={data.opportunities} view={data.view} />
            )}
          </section>

          <KeywordCapsules initial={data.keywords} />
        </>
      )}
    </div>
  );
}
