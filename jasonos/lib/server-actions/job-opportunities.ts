"use server";

import { revalidatePath } from "next/cache";
import { recordUserAction } from "@/lib/actions/action-log";
import { harvestJobAlertsFromGmail } from "@/lib/data/job-alert-harvest";
import { etToday } from "@/lib/dates";
import { createServiceRoleClient } from "@/lib/supabase/server";

type Result = { ok: true } | { ok: false; error: string };

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type OpportunityStatus = "new" | "pursuing" | "snoozed" | "passed";

function hasConfig() {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

function addCalendarDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export async function scanJobAlerts(runId?: string): Promise<
  | { ok: true; inserted: number; scanned: number; listed: number }
  | { ok: false; error: string }
> {
  const result = await harvestJobAlertsFromGmail(runId);
  revalidatePath("/job-alerts");
  if (!result.ok) return { ok: false, error: result.error || "Job alert scan failed." };
  return {
    ok: true,
    inserted: result.inserted,
    scanned: result.scanned,
    listed: result.listed,
  };
}

export async function deleteJobOpportunity(id: string): Promise<Result> {
  if (!hasConfig()) return { ok: false, error: "Not configured" };
  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid listing." };
  const sb = createServiceRoleClient();
  const { error } = await sb
    .from("job_opportunities")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", id)
    .is("deleted_at", null);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/job-alerts");
  return { ok: true };
}

export async function setJobOpportunityStatus(
  id: string,
  status: OpportunityStatus
): Promise<Result> {
  if (!hasConfig()) return { ok: false, error: "Not configured" };
  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid listing." };
  if (!["new", "pursuing", "snoozed", "passed"].includes(status)) {
    return { ok: false, error: "Invalid status." };
  }

  const sb = createServiceRoleClient();
  const { data: row, error: loadError } = await sb
    .from("job_opportunities")
    .select(
      "id,title,company,job_url,gmail_url,todo_id,status,deleted_at"
    )
    .eq("id", id)
    .maybeSingle();
  if (loadError) return { ok: false, error: loadError.message };
  if (!row || row.deleted_at) return { ok: false, error: "Listing not found." };

  const today = etToday();
  const patch: Record<string, unknown> = {
    status,
    status_changed_at: new Date().toISOString(),
    snoozed_until: status === "snoozed" ? addCalendarDays(today, 7) : null,
  };

  if (status === "pursuing" && !row.todo_id) {
    const title = row.company
      ? `Pursue: ${row.title} at ${row.company}`
      : `Pursue: ${row.title}`;
    const notes = (row.job_url as string | null) || (row.gmail_url as string | null) || null;
    const { data: todo, error: todoError } = await sb
      .from("todos")
      .insert({
        track: "job_search",
        title,
        notes,
        state: "open",
        source_type: "job_alert",
        tags: ["job-alert"],
      })
      .select("id")
      .maybeSingle();
    if (todoError) return { ok: false, error: todoError.message };
    if (todo?.id) patch.todo_id = todo.id;
  }

  const { error } = await sb
    .from("job_opportunities")
    .update(patch)
    .eq("id", id)
    .is("deleted_at", null);
  if (error) return { ok: false, error: error.message };

  const verb =
    status === "pursuing"
      ? "Pursued"
      : status === "snoozed"
        ? "Snoozed"
        : status === "passed"
          ? "Passed"
          : "Restored";
  const subject = [row.company, row.title].filter(Boolean).join(" — ") || row.title;
  await recordUserAction({
    verb,
    area: "Job Alerts",
    subject: String(subject),
    actor: "jason",
    targetTable: "job_opportunities",
    targetId: id,
    detail: status === "snoozed" ? `until ${patch.snoozed_until}` : status,
  });

  revalidatePath("/job-alerts");
  return { ok: true };
}
