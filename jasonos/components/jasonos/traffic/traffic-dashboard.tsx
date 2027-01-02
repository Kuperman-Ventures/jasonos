"use client";

import Link from "next/link";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TRAFFIC_EMPTY_MESSAGE } from "@/lib/site-traffic/copy";
import type { TrafficChange, TrafficRank, TrafficView } from "@/lib/site-traffic/aggregate";
import { siteFaviconUrl, type SiteId } from "@/lib/site-traffic/sites";
import { useState } from "react";

const LOOK: Record<SiteId, { color: string; tint: string; mark: string }> = {
  ka: { color: "#0b7a3e", tint: "#d6f0da", mark: "KA" },
  book: { color: "#0088b0", tint: "#e9f8ff", mark: "AI" },
  refactor: { color: "#854ece", tint: "#ece2ff", mark: "RS" },
  toolbox: { color: "#d55c13", tint: "#ffe0d2", mark: "AT" },
  college: { color: "#d6006c", tint: "#fff1f4", mark: "CD" },
};

export type TrafficProspect = {
  companyName: string;
  domain: string;
  pagesViewed: number | null;
  topPaths: { path: string; visits: number }[];
};

export type TrafficWatch = {
  watchedCount: number;
  capWarning: string | null;
  labelUrl: string | null;
  apolloOnly: { name: string; domain: string | null }[];
};

export function TrafficDashboard({
  view,
  prospects = [],
  watch = null,
}: {
  view: TrafficView;
  prospects?: TrafficProspect[];
  watch?: TrafficWatch | null;
}) {
  if (view.empty) {
    return (
      <div className="space-y-6">
        <Card>
          <CardContent>
            <p className="py-8 text-center text-sm text-muted-foreground">
              <Link href="/settings/connections" className="underline">
                {TRAFFIC_EMPTY_MESSAGE}
              </Link>
            </p>
          </CardContent>
        </Card>
        <ProspectsCard prospects={prospects} watch={watch} />
      </div>
    );
  }

  const plotted = view.sites.filter((site) => site.collecting);

  return (
    <div className="space-y-6">
      <Card className="pt-0">
        <div
          className="h-2 w-full"
          style={{
            background:
              "linear-gradient(90deg, #0b7a3e 0%, #0088b0 28%, #854ece 52%, #d55c13 76%, #d6006c 100%)",
          }}
        />
        <CardHeader>
          <CardTitle>Daily visits</CardTitle>
          <CardDescription>
            Last {view.days} days. Kuperman Advisors and the book count Google Analytics page views.
            The other sites count Vercel visitors.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2 text-xs">
            {plotted.map((site) => (
              <span
                key={site.site}
                className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 font-medium"
                style={{ backgroundColor: LOOK[site.site].tint, color: LOOK[site.site].color }}
              >
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: LOOK[site.site].color }}
                />
                {site.label}
              </span>
            ))}
          </div>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={view.chart} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <defs>
                  {plotted.map((site) => (
                    <linearGradient key={site.site} id={`traffic-${site.site}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={LOOK[site.site].color} stopOpacity={0.35} />
                      <stop offset="100%" stopColor={LOOK[site.site].color} stopOpacity={0.02} />
                    </linearGradient>
                  ))}
                </defs>
                <CartesianGrid stroke="var(--jos-line)" vertical={false} />
                <XAxis
                  dataKey="day"
                  tickFormatter={shortDay}
                  interval={Math.max(0, Math.floor(view.chart.length / 5) - 1)}
                  tick={{ fontSize: 11 }}
                />
                <YAxis allowDecimals={false} width={36} tick={{ fontSize: 11 }} />
                <ChartTooltip
                  labelFormatter={(label) => String(label)}
                  formatter={(value, name) => [formatCount(Number(value)), siteName(view, String(name))]}
                />
                {plotted.map((site) => (
                  <Area
                    key={site.site}
                    type="monotone"
                    dataKey={site.site}
                    name={site.site}
                    stroke={LOOK[site.site].color}
                    strokeWidth={2.5}
                    fill={`url(#traffic-${site.site})`}
                    dot={false}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {view.sites.map((site) => {
          const look = LOOK[site.site];
          const series = view.chart.map((point) => point[site.site]);
          return (
            <Card key={site.site} className="pt-0">
              <div className="h-2 w-full" style={{ backgroundColor: look.color }} />
              <CardHeader>
                <div className="flex items-start gap-3">
                  <SiteMark host={site.host} color={look.color} fallback={look.mark} />
                  <div className="min-w-0">
                    <CardTitle>{site.label}</CardTitle>
                    <CardDescription>{site.host}</CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {site.collecting ? (
                  <>
                    <Spark points={series.slice(-14)} color={look.color} />
                    <div className="grid grid-cols-2 gap-3">
                      <Metric
                        label={site.site === "ka" || site.site === "book" ? "Users · 7 days" : "Visitors · 7 days"}
                        value={site.visitors}
                        change={site.visitorsChange}
                        tint={look.tint}
                      />
                      <Metric
                        label={
                          site.site === "ka" || site.site === "book"
                            ? "Page views · 7 days"
                            : "Pageviews · 7 days"
                        }
                        value={site.pageviews}
                        change={site.pageviewsChange}
                        tint={look.tint}
                      />
                      {site.homepagePageviews != null ? (
                        <Metric
                          label="Homepage page views · 7 days"
                          value={site.homepagePageviews}
                          change={null}
                          tint={look.tint}
                        />
                      ) : null}
                      {site.newsletter != null ? (
                        <Metric
                          label="Newsletter signups · 7 days"
                          value={site.newsletter}
                          change={site.newsletterChange}
                          tint={look.tint}
                        />
                      ) : null}
                      {site.worksheets != null ? (
                        <Metric
                          label="Worksheet downloads · 7 days"
                          value={site.worksheets}
                          change={site.worksheetsChange}
                          tint={look.tint}
                        />
                      ) : null}
                    </div>
                    <RankTable title="Referrers · 30 days" rows={site.referrers} />
                    <SourceTable rows={site.sources} />
                    <RankTable title="Pages · 30 days" rows={site.pages} />
                    {site.smokeTests ? <SmokeTestLabel smoke={site.smokeTests} /> : null}
                    {site.note ? <SiteNote note={site.note} /> : null}
                  </>
                ) : (
                  <div className="space-y-3">
                    <WaitingBars color={look.color} />
                    <p className="text-sm leading-snug text-muted-foreground">{site.waiting}</p>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
      <ProspectsCard prospects={prospects} watch={watch} />
    </div>
  );
}

function ProspectsCard({
  prospects,
  watch,
}: {
  prospects: TrafficProspect[];
  watch?: TrafficWatch | null;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Prospects seen on the site, 7 days</CardTitle>
        <CardDescription>
          Checks the accounts on my Apollo Website watch list and active sequences. Companies not
          on those lists are not shown.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {watch ? <WatchSummary watch={watch} /> : null}
        {prospects.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            None of those accounts visited in the last 7 days.
          </p>
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {prospects.map((company) => (
                <tr key={company.domain} className="border-b border-border/40 last:border-0">
                  <td className="py-2 pr-3 align-top">
                    <div className="font-medium">{company.companyName}</div>
                    <div className="text-xs text-muted-foreground">{company.domain}</div>
                    {company.topPaths.length ? (
                      <div className="mt-1 text-xs text-muted-foreground">
                        {company.topPaths.map((item) => item.path).join(", ")}
                      </div>
                    ) : null}
                  </td>
                  <td className="py-2 text-right align-top tabular-nums">
                    {company.pagesViewed == null ? "—" : formatCount(company.pagesViewed)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

function WatchSummary({ watch }: { watch: TrafficWatch }) {
  return (
    <div className="space-y-3 text-sm">
      <p>
        {watch.watchedCount.toLocaleString("en-US")} accounts on the Website watch list.
        {watch.labelUrl ? (
          <>
            {" "}
            <a href={watch.labelUrl} className="underline" target="_blank" rel="noreferrer">
              Open the list in Apollo
            </a>
          </>
        ) : null}
      </p>
      {watch.capWarning ? <p className="text-amber-700">{watch.capWarning}</p> : null}
      <div>
        <h3 className="text-xs font-medium text-muted-foreground">Watched in Apollo only</h3>
        {watch.apolloOnly.length === 0 ? (
          <p className="mt-1 text-muted-foreground">None. Every labeled account is one JasonOS is watching.</p>
        ) : (
          <ul className="mt-1 space-y-1">
            {watch.apolloOnly.map((company) => (
              <li key={`${company.name}-${company.domain ?? ""}`}>
                {company.name}
                {company.domain ? <span className="text-muted-foreground"> · {company.domain}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function SmokeTestLabel({
  smoke,
}: {
  smoke: { runs: number; passed: number; failed: number; synced: boolean };
}) {
  let detail = "Smoke tests have not been labeled yet. Run Sync now in Settings.";
  if (smoke.synced && smoke.runs === 0) {
    detail = "No smoke-test runs in the last 7 days.";
  } else if (smoke.synced) {
    const runWord = smoke.runs === 1 ? "run" : "runs";
    detail =
      smoke.failed > 0
        ? `${smoke.runs} ${runWord}, ${smoke.passed} passed, ${smoke.failed} failed.`
        : `${smoke.runs} ${runWord}, all passed.`;
  }
  return (
    <div className="rounded-lg border border-border/70 px-3 py-2">
      <div className="text-xs font-medium text-muted-foreground">Smoke tests · 7 days</div>
      <p className="mt-1 text-sm">{detail}</p>
      <p className="mt-1 text-xs leading-snug text-muted-foreground">
        Labeled separately. These automated checks are not included in the visitor count.
      </p>
    </div>
  );
}

function Spark({ points, color }: { points: number[]; color: string }) {
  if (points.length < 2) return null;
  const max = Math.max(...points, 1);
  const width = 240;
  const height = 48;
  const coords = points.map((value, index) => {
    const x = (index / (points.length - 1)) * width;
    const y = height - 4 - (value / max) * (height - 10);
    return { x, y };
  });
  const line = coords.map((point, index) => `${index === 0 ? "M" : "L"}${point.x},${point.y}`).join(" ");
  const fill = `${line} L${width},${height} L0,${height} Z`;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-12 w-full" aria-hidden>
      <path d={fill} fill={color} opacity={0.18} />
      <path d={line} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" />
    </svg>
  );
}

function SiteMark({ host, color, fallback }: { host: string; color: string; fallback: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) {
    return (
      <span
        className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-sm font-extrabold text-white"
        style={{ backgroundColor: color }}
      >
        {fallback}
      </span>
    );
  }
  return (
    <span
      className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-lg bg-white"
      style={{ boxShadow: `inset 0 0 0 2px ${color}` }}
    >
      <img
        src={siteFaviconUrl(host)}
        alt=""
        width={28}
        height={28}
        className="h-7 w-7 object-contain"
        onError={() => setBroken(true)}
      />
    </span>
  );
}

function SiteNote({ note }: { note: string }) {
  return <p className="text-xs leading-snug text-muted-foreground">{note}</p>;
}

function WaitingBars({ color }: { color: string }) {
  const heights = [14, 22, 10, 28, 16, 24, 12];
  return (
    <svg viewBox="0 0 140 40" className="h-12 w-full" aria-hidden>
      {heights.map((bar, index) => (
        <rect
          key={index}
          x={8 + index * 18}
          y={36 - bar}
          width="10"
          height={bar}
          rx="2"
          fill={color}
          opacity={0.35 + (index % 3) * 0.15}
        />
      ))}
    </svg>
  );
}

function Metric({
  label,
  value,
  change,
  tint,
}: {
  label: string;
  value: number;
  change: TrafficChange | null;
  tint: string;
}) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg px-2.5 py-2" style={{ backgroundColor: tint }}>
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className="text-lg font-extrabold tabular-nums">{formatCount(value)}</span>
      <span className="text-[11px] text-muted-foreground">{formatChange(change)}</span>
    </div>
  );
}

function RankTable({ title, rows }: { title: string; rows: TrafficRank[] }) {
  return (
    <section>
      <h3 className="mb-1 text-xs font-medium text-muted-foreground">{title}</h3>
      <table className="w-full text-xs">
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td className="py-1.5 text-muted-foreground">None in this window.</td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={row.key} className="border-b border-border/40 last:border-0">
                <td className="max-w-[180px] truncate py-1.5 pr-2">{row.label}</td>
                <td className="py-1.5 text-right tabular-nums">{formatCount(row.value)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </section>
  );
}

function SourceTable({
  rows,
}: {
  rows: Array<TrafficRank & { medium: string | null; campaign: string | null }>;
}) {
  return (
    <section>
      <h3 className="mb-1 text-xs font-medium text-muted-foreground">UTM sources · 30 days</h3>
      <table className="w-full text-xs">
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td className="py-1.5 text-muted-foreground">None in this window.</td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={row.key} className="border-b border-border/40 last:border-0">
                <td className="max-w-[180px] truncate py-1.5 pr-2">
                  <Tooltip>
                    <TooltipTrigger className="cursor-default truncate text-left">
                      {row.label}
                    </TooltipTrigger>
                    <TooltipContent>
                      Medium: {row.medium ?? "not broken out"}
                      <br />
                      Campaign: {row.campaign ?? "not broken out"}
                    </TooltipContent>
                  </Tooltip>
                </td>
                <td className="py-1.5 text-right tabular-nums">{formatCount(row.value)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </section>
  );
}

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

export function formatChange(change: TrafficChange | null): string {
  if (!change) return "no prior week";
  const sign = change.diff > 0 ? "+" : "";
  const pct =
    change.pct == null ? "" : ` · ${change.pct > 0 ? "+" : ""}${change.pct}%`;
  return `${sign}${change.diff.toLocaleString("en-US")}${pct} vs prior week`;
}

function shortDay(ymd: string): string {
  const [, month, day] = ymd.split("-");
  return `${Number(month)}/${Number(day)}`;
}

function siteName(view: TrafficView, id: string): string {
  return view.sites.find((site) => site.site === id)?.label ?? id;
}

export { TRAFFIC_EMPTY_MESSAGE };
