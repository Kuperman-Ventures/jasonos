import "server-only";

import { addDaysYmd, etToday } from "@/lib/dates";
import { buildTrafficView, type TrafficView } from "@/lib/site-traffic/aggregate";
import {
  DIMENSIONS,
  METRICS,
  type TrafficDimension,
  type TrafficMetric,
  type TrafficRow,
} from "@/lib/site-traffic/rows";
import { isSiteId, type SiteId } from "@/lib/site-traffic/sites";
import { createServiceRoleClient } from "@/lib/supabase/server";

const PAGE = 1000;

export async function getSiteTrafficView(input: {
  site?: string;
  days?: number;
  today?: string;
} = {}): Promise<TrafficView> {
  const today = input.today ?? etToday();
  const days = input.days ?? 30;
  const site = input.site && isSiteId(input.site) ? input.site : undefined;
  const headline = Math.min(7, Math.max(1, days));
  const span = Math.max(days, headline * 2);
  const since = addDaysYmd(today, -(Math.min(90, Math.max(1, span)) - 1));
  const totalCount = await countTrafficRows();
  const rows = totalCount === 0 ? [] : await loadTrafficRows(since);
  return buildTrafficView(rows, { today, days, site, empty: totalCount === 0 });
}

export async function upsertTrafficRows(rows: TrafficRow[]): Promise<number> {
  if (!rows.length) return 0;
  const sb = createServiceRoleClient();
  const fetchedAt = new Date().toISOString();
  let written = 0;
  for (let i = 0; i < rows.length; i += 400) {
    const chunk = rows.slice(i, i + 400).map((row) => ({
      day: row.day,
      site: row.site,
      metric: row.metric,
      dimension: row.dimension,
      key: row.key,
      value: row.value,
      fetched_at: fetchedAt,
    }));
    const { error } = await sb
      .from("site_traffic_daily")
      .upsert(chunk, { onConflict: "day,site,metric,dimension,key" });
    if (error) throw new Error(error.message);
    written += chunk.length;
  }
  return written;
}

async function countTrafficRows(): Promise<number> {
  const sb = createServiceRoleClient();
  const { count, error } = await sb
    .from("site_traffic_daily")
    .select("id", { count: "exact", head: true });
  if (error) throw new Error(error.message);
  return count ?? 0;
}

async function loadTrafficRows(since: string): Promise<TrafficRow[]> {
  const sb = createServiceRoleClient();
  const rows: TrafficRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from("site_traffic_daily")
      .select("day, site, metric, dimension, key, value")
      .gte("day", since)
      .order("day", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    for (const row of page) {
      const site = String(row.site);
      const dimension = asDimension(row.dimension);
      const metric = asMetric(row.metric);
      if (!isSiteId(site) || !dimension || !metric) continue;
      rows.push({
        day: String(row.day).slice(0, 10),
        site,
        metric,
        dimension,
        key: String(row.key ?? ""),
        value: Number(row.value) || 0,
      });
    }
    if (page.length < PAGE) break;
  }
  return rows;
}

function asDimension(value: unknown): TrafficDimension | null {
  return DIMENSIONS.find((dimension) => dimension === value) ?? null;
}

function asMetric(value: unknown): TrafficMetric | null {
  return METRICS.find((metric) => metric === value) ?? null;
}

export type { SiteId };
