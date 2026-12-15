"use client";

import Link from "next/link";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TRAFFIC_EMPTY_MESSAGE } from "@/lib/site-traffic/copy";
import type { TrafficChange, TrafficRank, TrafficView } from "@/lib/site-traffic/aggregate";
import type { SiteId } from "@/lib/site-traffic/sites";

const LINE: Record<SiteId, string> = {
  ka: "#1E6B3C",
  book: "#2E75B6",
  refactor: "#9B6BAE",
};

export function TrafficDashboard({ view }: { view: TrafficView }) {
  if (view.empty) {
    return (
      <Card>
        <CardContent>
          <p className="py-8 text-center text-sm text-muted-foreground">
            <Link href="/settings/connections" className="underline">
              {TRAFFIC_EMPTY_MESSAGE}
            </Link>
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Daily visitors</CardTitle>
          <CardDescription>Last {view.days} days</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
            {view.sites.map((site) => (
              <span key={site.site} className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: LINE[site.site] }}
                />
                {site.label}
              </span>
            ))}
          </div>
          <div className="h-40 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={view.chart} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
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
                {view.sites.map((site) => (
                  <Line
                    key={site.site}
                    type="monotone"
                    dataKey={site.site}
                    name={site.site}
                    stroke={LINE[site.site]}
                    strokeWidth={2}
                    dot={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        {view.sites.map((site) => (
          <Card key={site.site}>
            <CardHeader>
              <CardTitle>{site.label}</CardTitle>
              <CardDescription>{site.host}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <Metric label="Visitors · 7 days" value={site.visitors} change={site.visitorsChange} />
                <Metric label="Pageviews · 7 days" value={site.pageviews} change={site.pageviewsChange} />
                {site.newsletter != null ? (
                  <Metric
                    label="Newsletter signups · 7 days"
                    value={site.newsletter}
                    change={site.newsletterChange}
                  />
                ) : null}
                {site.worksheets != null ? (
                  <Metric
                    label="Worksheet downloads · 7 days"
                    value={site.worksheets}
                    change={site.worksheetsChange}
                  />
                ) : null}
              </div>
              <RankTable title="Referrers · 30 days" rows={site.referrers} />
              <SourceTable rows={site.sources} />
              <RankTable title="Pages · 30 days" rows={site.pages} />
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

function Metric({
  label,
  value,
  change,
}: {
  label: string;
  value: number;
  change: TrafficChange | null;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className="text-sm font-semibold tabular-nums">{formatCount(value)}</span>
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
