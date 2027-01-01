import { etYmd } from "@/lib/dates";
import { SYNC_DAYS, recentDays, type TrafficRow } from "@/lib/site-traffic/rows";

export const SMOKE_SITE = "toolbox" as const;
export const SMOKE_RUNS_KEY = "runs";
export const SMOKE_PASSED_KEY = "passed";
export const SMOKE_FAILED_KEY = "failed";

export type SmokeRun = {
  createdAt: string;
  failed: number | null;
};

export type SmokeHeadline = {
  runs: number;
  passed: number;
  failed: number;
  synced: boolean;
};

/** Turn recorded smoke-test runs into daily rows. A missing day is stored as zero runs. */
export function smokeRowsFromRuns(runs: SmokeRun[], today: string): TrafficRow[] {
  const days = recentDays(today, SYNC_DAYS);
  const allowed = new Set(days);
  const counts = new Map<string, { runs: number; passed: number; failed: number }>();
  for (const day of days) counts.set(day, { runs: 0, passed: 0, failed: 0 });

  for (const run of runs) {
    const day = etYmd(run.createdAt);
    if (!allowed.has(day)) continue;
    const bucket = counts.get(day);
    if (!bucket) continue;
    bucket.runs += 1;
    if (run.failed === 0) bucket.passed += 1;
    else bucket.failed += 1;
  }

  const rows: TrafficRow[] = [];
  for (const day of days) {
    const bucket = counts.get(day) ?? { runs: 0, passed: 0, failed: 0 };
    rows.push(
      smokeRow(day, SMOKE_RUNS_KEY, bucket.runs),
      smokeRow(day, SMOKE_PASSED_KEY, bucket.passed),
      smokeRow(day, SMOKE_FAILED_KEY, bucket.failed)
    );
  }
  return rows;
}

function smokeRow(day: string, key: string, value: number): TrafficRow {
  return {
    day,
    site: SMOKE_SITE,
    metric: "smoke_test",
    dimension: "total",
    key,
    value,
  };
}

export function readSmokeRun(row: { created_at?: unknown; metadata?: unknown }): SmokeRun | null {
  if (typeof row.created_at !== "string" || !row.created_at) return null;
  const metadata =
    row.metadata && typeof row.metadata === "object" ? (row.metadata as { failed?: unknown }) : null;
  const failed = typeof metadata?.failed === "number" ? metadata.failed : Number(metadata?.failed);
  return {
    createdAt: row.created_at,
    failed: Number.isFinite(failed) ? failed : null,
  };
}

export function smokeHeadline(rows: TrafficRow[], from: string, to: string): SmokeHeadline {
  let runs = 0;
  let passed = 0;
  let failed = 0;
  let synced = false;
  for (const row of rows) {
    if (row.site !== SMOKE_SITE || row.metric !== "smoke_test" || row.dimension !== "total") continue;
    if (row.day < from || row.day > to) continue;
    synced = true;
    if (row.key === SMOKE_RUNS_KEY) runs += row.value;
    if (row.key === SMOKE_PASSED_KEY) passed += row.value;
    if (row.key === SMOKE_FAILED_KEY) failed += row.value;
  }
  return { runs, passed, failed, synced };
}
