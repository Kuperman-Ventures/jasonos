import { jasonosDb, publicDb } from "./db";
import { sanitizeSearch, uniqueAlerts } from "./result";
import { sanitizeGmailThreadUrl } from "@/lib/integrations/gmail-links";

function etDate(date = new Date()): string {
  return date.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

function companyName(row: { companies?: unknown }): string | null {
  const company = row.companies as { name?: string } | { name?: string }[] | null;
  if (Array.isArray(company)) return company[0]?.name ?? null;
  return company?.name ?? null;
}

function clip(value: unknown, max = 500): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

// MCP queries both public and jasonos schemas with the same PostgREST shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = { from: (table: string) => any };

async function firstOk<T>(jobs: Array<() => Promise<T | null>>): Promise<T | null> {
  for (const job of jobs) {
    try {
      const value = await job();
      if (value) return value;
    } catch {
      // Table may live on the other schema.
    }
  }
  return null;
}

export function listJasonosAreas() {
  return {
    ok: true,
    note: "Claude has full JasonOS read access, plus publish_morning_brief / publish_inbox_dispatch for the weekday publisher. Always publish with those tools (or the HTTP publish routes). Never use Supabase execute_sql — especially never DELETE morning_briefs or inbox_dispatches.",
    areas: [
      { area: "today", tools: ["get_today", "get_status"] },
      { area: "must_dos_and_cards", tools: ["get_must_dos", "list_action_cards"] },
      { area: "todos_and_projects", tools: ["list_todos", "list_projects"] },
      {
        area: "project_pages",
        tools: [
          "create_project",
          "get_project_dashboard",
          "set_project_dashboard",
          "update_project_dashboard_section",
          "list_project_links",
          "add_project_link",
        ],
      },
      { area: "morning_brief", tools: ["get_morning_brief", "publish_morning_brief"] },
      { area: "inbox", tools: ["get_inbox_dispatch", "publish_inbox_dispatch"] },
      {
        area: "commitments",
        tools: ["get_commitment_check", "publish_commitment_check", "set_commitment_item_state"],
      },
      {
        area: "webinars",
        tools: [
          "list_webinar_topics",
          "list_webinar_candidates",
          "publish_webinar_session",
          "set_webinar_session_status",
          "publish_webinar_digest",
          "get_webinar_digest",
        ],
      },
      {
        area: "fuck_you_batman",
        tools: [
          "get_fyb_state",
          "upsert_fyb_decision",
          "record_fyb_decision",
          "upsert_fyb_entry",
          "approve_fyb_entry",
          "request_fyb_entry_changes",
        ],
      },
      { area: "outreach", tools: ["get_outreach_queue", "list_outreach_people", "get_contact", "list_suggested_contacts"] },
      {
        area: "meetings",
        tools: [
          "list_meetings",
          "list_upcoming_meeting_preps",
          "list_playbooks",
          "list_decks",
          "get_deck",
          "create_deck",
          "set_deck_slides",
          "set_goal",
          "run_ai_help",
          "attach_meeting",
          "get_transcript",
          "review_run",
          "get_review",
          "set_rubric",
          "get_default_rubric",
          "set_default_rubric",
          "attach_transcript",
          "list_recent_notes",
        ],
      },
      { area: "jobs", tools: ["get_scoreboard", "get_job_alerts", "list_interview_preps"] },
      { area: "alerts", tools: ["get_status", "get_alerts", "list_alerts"] },
      { area: "post_master", tools: ["list_post_master_projects", "list_weekly_provocations"] },
      {
        area: "network_screen",
        tools: [
          "import_network_screen",
          "get_network_screen",
          "list_pending_intros",
          "list_network_bench",
        ],
      },
      { area: "connections", tools: ["get_connection_status"] },
      { area: "site_traffic", tools: ["get_site_traffic"] },
      {
        area: "connections_register",
        tools: [
          "get_connections_register",
          "list_connection_changes",
          "upsert_connection_grant",
          "update_connection_grant",
          "delete_connection_grant",
          "upsert_connection_node",
          "upsert_connection_coverage",
          "import_connections_register",
        ],
      },
    ],
  };
}

export async function getMorningBrief(input: { date?: string } = {}) {
  const today = etDate();
  const wanted = /^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "") ? input.date : undefined;
  const cols = "id,brief_date,content_md,created_at";

  const load = async (db: AnyDb) => {
    if (wanted) {
      const { data, error } = await db.from("morning_briefs").select(cols).eq("brief_date", wanted).maybeSingle();
      if (error) throw error;
      if (data) return data;
    }
    const todayRes = await db.from("morning_briefs").select(cols).eq("brief_date", today).maybeSingle();
    if (todayRes.error) throw todayRes.error;
    if (todayRes.data) return todayRes.data;
    const latest = await db.from("morning_briefs").select(cols).order("brief_date", { ascending: false }).limit(1).maybeSingle();
    if (latest.error) throw latest.error;
    return latest.data;
  };

  const row = await firstOk([
    async () => load(publicDb()),
    async () => load(jasonosDb()),
  ]);
  if (!row) return { ok: true, brief: null, date: today };

  return {
    ok: true,
    date: today,
    brief_date: row.brief_date,
    is_stale: row.brief_date !== today,
    created_at: row.created_at,
    content_md: typeof row.content_md === "string" ? row.content_md.slice(0, 12000) : "",
  };
}

function slimInboxItems(items: unknown, kind: "boarding" | "holding" | "noise"): Record<string, unknown>[] {
  if (!Array.isArray(items)) return [];
  const out: Record<string, unknown>[] = [];
  for (const item of items.slice(0, kind === "noise" ? 20 : 30)) {
    if (!item || typeof item !== "object") continue;
    const i = item as Record<string, unknown>;
    if (kind === "noise") {
      out.push({
        label: i.label ?? i.name ?? i.sender ?? null,
        count: i.count ?? i.n ?? null,
        subject: clip(i.subject, 160),
      });
      continue;
    }
    out.push({
      name: i.name ?? null,
      email: i.email ?? null,
      subject: i.subject ?? null,
      urgency: i.urgency ?? null,
      received_at: i.receivedAt ?? i.received_at ?? null,
      elevator: clip(i.elevator, 400),
      original: clip(i.original ?? i.body ?? i.snippet, 500),
      draft: clip(i.draft, 600),
      draft_saved: i.draftSaved === true,
    });
  }
  return out;
}

export async function getInboxDispatch() {
  const today = etDate();
  const load = async (db: AnyDb) => {
    const todayRes = await db
      .from("inbox_dispatches")
      .select("dispatch_date,payload,created_at")
      .eq("dispatch_date", today)
      .maybeSingle();
    if (todayRes.error) throw todayRes.error;
    if (todayRes.data) return todayRes.data;
    const latest = await db
      .from("inbox_dispatches")
      .select("dispatch_date,payload,created_at")
      .order("dispatch_date", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (latest.error) throw latest.error;
    return latest.data;
  };

  const row = await firstOk([
    async () => load(publicDb()),
    async () => load(jasonosDb()),
  ]);
  if (!row) return { ok: true, dispatch: null, date: today };

  const payload = row.payload && typeof row.payload === "object" ? (row.payload as Record<string, unknown>) : {};
  return {
    ok: true,
    date: today,
    dispatch_date: row.dispatch_date,
    is_stale: row.dispatch_date !== today,
    created_at: row.created_at,
    boarding: slimInboxItems(payload.boarding, "boarding"),
    holding: slimInboxItems(payload.holding, "holding"),
    noise: slimInboxItems(payload.noise, "noise"),
  };
}

export async function getOutreachQueue(input: { limit?: number } = {}) {
  const today = etDate();
  const limit = Math.min(Math.max(input.limit ?? 40, 1), 80);
  const sb = jasonosDb();
  const { data, error } = await sb
    .from("contacts")
    .select(
      "id,name,title,vip,intent,cadence_interval,relevance_tier,network_degree,next_touch_date,last_touch_date,last_touch_channel,companies(name)"
    )
    .not("next_touch_date", "is", null)
    .lte("next_touch_date", today)
    .order("next_touch_date", { ascending: true })
    .limit(limit);
  if (error) throw new Error(error.message);
  return {
    date: today,
    due_or_overdue: (data ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      title: row.title,
      company: companyName(row),
      vip: row.vip,
      intent: row.intent,
      cadence_interval: row.cadence_interval,
      relevance_tier: row.relevance_tier,
      network_degree: row.network_degree,
      next_touch_date: row.next_touch_date,
      last_touch_date: row.last_touch_date,
      last_touch_channel: row.last_touch_channel,
    })),
  };
}

export async function listOutreachPeople(input: { query?: string; intent?: string; limit?: number } = {}) {
  const limit = Math.min(Math.max(input.limit ?? 30, 1), 60);
  const sb = jasonosDb();
  let query = sb
    .from("contacts")
    .select(
      "id,name,title,vip,intent,relationship_type,cadence_interval,relevance_tier,network_degree,next_touch_date,last_touch_date,last_touch_channel,emails,linkedin_url,companies(name)"
    )
    .order("name", { ascending: true })
    .limit(limit);

  const q = input.query ? sanitizeSearch(input.query) : "";
  if (q) query = query.or(`name.ilike."%${q}%",title.ilike."%${q}%"`);
  if (input.intent?.trim()) query = query.eq("intent", input.intent.trim());

  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return {
    query: q || null,
    intent: input.intent ?? null,
    people: (data ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      title: row.title,
      company: companyName(row),
      vip: row.vip,
      intent: row.intent,
      relationship_type: row.relationship_type,
      cadence_interval: row.cadence_interval,
      relevance_tier: row.relevance_tier,
      network_degree: row.network_degree,
      next_touch_date: row.next_touch_date,
      last_touch_date: row.last_touch_date,
      last_touch_channel: row.last_touch_channel,
      emails: row.emails,
      linkedin_url: row.linkedin_url,
    })),
  };
}

export async function getContact(input: { id?: string; name?: string }) {
  const sb = jasonosDb();
  let row: Record<string, unknown> | null = null;
  if (input.id) {
    const { data, error } = await sb
      .from("contacts")
      .select(
        "id,name,title,vip,intent,personal_goal,relationship_type,cadence_interval,relevance_tier,network_degree,next_touch_date,last_touch_date,last_touch_channel,emails,phone,linkedin_url,notes,tags,tracks,companies(name)"
      )
      .eq("id", input.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    row = data as Record<string, unknown> | null;
  } else {
    const q = sanitizeSearch(input.name ?? "");
    if (!q) throw new Error("Pass id or name.");
    const { data, error } = await sb
      .from("contacts")
      .select(
        "id,name,title,vip,intent,personal_goal,relationship_type,cadence_interval,relevance_tier,network_degree,next_touch_date,last_touch_date,last_touch_channel,emails,phone,linkedin_url,notes,tags,tracks,companies(name)"
      )
      .ilike("name", `%${q}%`)
      .order("name", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    row = data as Record<string, unknown> | null;
  }
  if (!row) return { ok: false, error: "No contact found." };

  const { data: touches } = await sb
    .from("contact_touches")
    .select("id,channel,direction,touched_at,source,brief,subject")
    .eq("contact_id", row.id)
    .order("touched_at", { ascending: false })
    .limit(12);

  return {
    ok: true,
    contact: {
      ...row,
      company: companyName(row as { companies?: unknown }),
      notes: clip(row.notes, 800),
      companies: undefined,
    },
    recent_touches: touches ?? [],
  };
}

export async function listSuggestedContacts(input: { limit?: number } = {}) {
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 50);
  const sb = jasonosDb();
  const { data, error } = await sb
    .from("contact_candidates")
    .select("id,name,email,company,status,inbound_count,outbound_count,last_seen,last_subject,created_at")
    .eq("status", "new")
    .order("last_seen", { ascending: false, nullsFirst: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return { candidates: data ?? [] };
}

export async function listMeetings(input: { limit?: number } = {}) {
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 50);
  const sb = jasonosDb();
  const { data, error } = await sb
    .from("meetings")
    .select("id,contact_id,scheduled_at,channel,status,title,prep_goal,next_step,held_at,calendar_url")
    .order("scheduled_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return { meetings: data ?? [] };
}

export async function listUpcomingMeetingPreps(input: { days?: number } = {}) {
  const { listUpcomingMeetingPreps: list } = await import("./plans");
  return list(input);
}

export async function getJobAlerts(input: { limit?: number } = {}) {
  const limit = Math.min(Math.max(input.limit ?? 30, 1), 60);
  const sb = jasonosDb();
  const [opps, keywords, harvest] = await Promise.all([
    sb
      .from("job_opportunities")
      .select(
        "id,title,company,location,compensation,status,job_url,gmail_url,gmail_thread_id,account_email,received_at,first_seen_at"
      )
      .is("deleted_at", null)
      .neq("status", "passed")
      .order("received_at", { ascending: false })
      .limit(limit),
    sb.from("job_alert_keywords").select("id,keyword").order("keyword", { ascending: true }).limit(80),
    sb.from("job_alert_harvest_state").select("last_run_at,label_name,error,account_email").limit(1).maybeSingle(),
  ]);
  if (opps.error) throw new Error(opps.error.message);
  const opportunities = (opps.data ?? []).map((row) => {
    const {
      gmail_thread_id: threadId,
      account_email: accountEmail,
      gmail_url: gmailUrl,
      ...rest
    } = row as {
      gmail_thread_id: string | null;
      account_email: string | null;
      gmail_url: string | null;
      [key: string]: unknown;
    };
    return {
      ...rest,
      gmail_url: sanitizeGmailThreadUrl(gmailUrl, threadId, accountEmail),
    };
  });
  return {
    last_scan: harvest.data ?? null,
    keywords: keywords.data ?? [],
    opportunities,
  };
}

export async function listInterviewPreps(input: { limit?: number } = {}) {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 40);
  const sb = jasonosDb();
  const { data, error } = await sb
    .from("interview_preps")
    .select("id,company,role_title,updated_at,created_at")
    .order("updated_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return { preps: data ?? [] };
}

export async function listAlerts(input: { limit?: number } = {}) {
  const limit = Math.min(Math.max(input.limit ?? 30, 1), 60);
  const sb = jasonosDb();
  const { data, error } = await sb
    .from("alerts")
    .select("id,source,severity,category,title,body,state,created_at")
    .eq("state", "open")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message);

  const alerts = uniqueAlerts(data).slice(0, limit).map((row) => ({
    ...row,
    body: clip(row.body, 400),
  }));
  return { alerts };
}

export async function listProjects() {
  const sb = jasonosDb();
  const { data, error } = await sb
    .from("projects")
    .select("id,track,name,goal_statement,status,target_date,updated_at")
    .in("status", ["active", "paused"])
    .order("updated_at", { ascending: false })
    .limit(40);
  if (error) throw new Error(error.message);
  const projects = data ?? [];
  const ids = projects.map((p) => p.id);
  const { data: todos } = ids.length
    ? await sb.from("todos").select("id,project_id,state").in("project_id", ids).eq("state", "open")
    : { data: [] as { project_id: string }[] };
  const openByProject = new Map<string, number>();
  for (const todo of todos ?? []) {
    openByProject.set(todo.project_id, (openByProject.get(todo.project_id) ?? 0) + 1);
  }
  return {
    projects: projects.map((project) => ({
      ...project,
      open_todos: openByProject.get(project.id) ?? 0,
    })),
  };
}

export async function listProjectLinks(input: { project_slug: string }) {
  const sb = jasonosDb();
  const { data, error } = await sb
    .from("project_links")
    .select("id, title, url, kind, description, sort_order")
    .eq("project_slug", input.project_slug)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return { project_slug: input.project_slug, links: data ?? [] };
}

export async function listPostMasterProjects() {
  const sb = jasonosDb();
  const { data, error } = await sb
    .from("post_master_projects")
    .select("id,title,step,input_mode,idea_preview,topic,updated_at")
    .order("updated_at", { ascending: false })
    .limit(30);
  if (error) throw new Error(error.message);
  return {
    projects: (data ?? []).map((row) => ({
      ...row,
      idea_preview: clip(row.idea_preview, 280),
    })),
  };
}

export async function listWeeklyProvocations() {
  const sb = jasonosDb();
  const { data, error } = await sb
    .from("weekly_provocations")
    .select("id, from_name, from_email, subject, received_at, status, tldr, questions, thread_url")
    .order("received_at", { ascending: false })
    .limit(20);
  if (error) throw new Error(error.message);
  return {
    provocations: (data ?? []).map((row) => {
      const questions = Array.isArray(row.questions) ? row.questions : [];
      return {
        id: row.id,
        from: row.from_name || row.from_email,
        subject: row.subject,
        received_at: row.received_at,
        status: row.status,
        tldr: clip(row.tldr, 500),
        thread_url: row.thread_url,
        questions: questions.map((question) => {
          const item = question as { prompt?: unknown; sources?: unknown };
          return {
            prompt: clip(item.prompt, 300),
            source_count: Array.isArray(item.sources) ? item.sources.length : 0,
          };
        }),
      };
    }),
  };
}

export async function getConnectionStatus() {
  const db = publicDb();
  const { data, error } = await db
    .from("service_connections")
    .select(
      "service_name,status,connection_type,api_key_masked,health_status,error_message,connected_at,last_health_check"
    )
    .order("service_name", { ascending: true });
  if (error) throw new Error(error.message);

  type OauthRow = {
    provider: string;
    connected: boolean;
    needs_reconnect: boolean;
    missing_scopes: string[];
    error: string | null;
    email: string | null;
  };

  let oauth_connections: OauthRow[] = [];
  try {
    const [{ getGoogleConnectionStatus }, { getOutlookConnectionStatus }] =
      await Promise.all([
        import("@/lib/integrations/google-tokens"),
        import("@/lib/integrations/outlook-tokens"),
      ]);
    const [google, outlook] = await Promise.all([
      getGoogleConnectionStatus(),
      getOutlookConnectionStatus(),
    ]);
    oauth_connections = [
      {
        provider: "google",
        connected: google.advisorsConnected,
        needs_reconnect: google.advisorsNeedsReconnect,
        missing_scopes: google.advisorsMissingScopes,
        error: google.advisorsError,
        email: google.advisorsEmail,
      },
      {
        provider: "google_gmail",
        connected: google.gmailConnected,
        needs_reconnect: google.gmailNeedsReconnect,
        missing_scopes: google.gmailMissingScopes,
        error: google.gmailError,
        email: google.gmailEmail,
      },
      {
        provider: "outlook",
        connected: outlook.connected,
        needs_reconnect: outlook.needsReconnect,
        missing_scopes: outlook.missingScopes,
        error: outlook.error,
        email: outlook.email,
      },
    ].filter((row) => row.connected || row.needs_reconnect);
  } catch {
    oauth_connections = [];
  }

  return {
    services: data ?? [],
    oauth_connections,
  };
}
