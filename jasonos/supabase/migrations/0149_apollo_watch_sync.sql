-- JasonOS's view of which companies should carry Apollo's Website watch label.

set search_path = jasonos, public;

create table if not exists jasonos.apollo_account_map (
  company_key text primary key,
  domain text,
  name text not null default '',
  apollo_account_id text,
  organization_id text,
  resolved_at timestamptz not null default now()
);

comment on table jasonos.apollo_account_map is
  'Apollo account ids resolved from a company domain or name. Later watches reuse the cached id.';

create index if not exists apollo_account_map_account_idx
  on jasonos.apollo_account_map (apollo_account_id);

create table if not exists jasonos.apollo_watch_state (
  company_key text primary key,
  domain text,
  name text not null default '',
  apollo_account_id text,
  watching boolean not null default false,
  watched_since timestamptz,
  last_activity_at timestamptz,
  cap_skipped_at timestamptz,
  updated_at timestamptz not null default now()
);

comment on table jasonos.apollo_watch_state is
  'Whether JasonOS currently wants the Website watch label on this company.';

create table if not exists jasonos.apollo_watch_log (
  id uuid primary key default gen_random_uuid(),
  company text not null,
  action text not null,
  reason text not null default '',
  at timestamptz not null default now()
);

comment on table jasonos.apollo_watch_log is
  'Every Website watch add, remove, and cap skip.';

create index if not exists apollo_watch_log_at_idx
  on jasonos.apollo_watch_log (at desc);

create table if not exists jasonos.apollo_watch_jobs (
  id uuid primary key default gen_random_uuid(),
  company_key text not null,
  domain text,
  name text not null default '',
  action text not null check (action in ('add', 'remove')),
  reason text not null default '',
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now()
);

comment on table jasonos.apollo_watch_jobs is
  'Label changes Apollo did not accept. The daily sync retries them.';

create index if not exists apollo_watch_jobs_key_idx
  on jasonos.apollo_watch_jobs (company_key, action);

alter table jasonos.apollo_account_map enable row level security;
alter table jasonos.apollo_watch_state enable row level security;
alter table jasonos.apollo_watch_log enable row level security;
alter table jasonos.apollo_watch_jobs enable row level security;

revoke all on table jasonos.apollo_account_map from anon, authenticated;
revoke all on table jasonos.apollo_watch_state from anon, authenticated;
revoke all on table jasonos.apollo_watch_log from anon, authenticated;
revoke all on table jasonos.apollo_watch_jobs from anon, authenticated;

grant all on table jasonos.apollo_account_map to service_role;
grant all on table jasonos.apollo_watch_state to service_role;
grant all on table jasonos.apollo_watch_log to service_role;
grant all on table jasonos.apollo_watch_jobs to service_role;
