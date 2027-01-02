-- Accounts Jason checks for visits, one company at a time.
-- Apollo has no endpoint that lists every visiting company.

set search_path = jasonos, public;

create table if not exists jasonos.apollo_watch_accounts (
  apollo_account_id text primary key,
  organization_id text,
  name text not null default '',
  domain text,
  industry text,
  employee_count text,
  labels text[] not null default '{}',
  refreshed_at timestamptz not null default now(),
  visitors_checked_on date
);

comment on table jasonos.apollo_watch_accounts is
  'Apollo accounts on the Website watch list or in an active sequence. Refreshed daily. visitors_checked_on lets a rate-limited run continue the next sync.';

comment on column jasonos.apollo_watch_accounts.visitors_checked_on is
  'The America/New_York day this account was already asked about. Null means the next sync should check it.';

alter table jasonos.apollo_watch_accounts enable row level security;

revoke all on table jasonos.apollo_watch_accounts from anon, authenticated;

grant all on table jasonos.apollo_watch_accounts to service_role;

alter table jasonos.site_visitor_companies
  add column if not exists top_paths jsonb not null default '[]'::jsonb;

comment on column jasonos.site_visitor_companies.top_paths is
  'Top pages Apollo returned for this company on kupermanadvisors.com. Each item is {path, visits}.';

comment on table jasonos.site_visitor_companies is
  'Prospects on the Apollo Website watch list or in an active sequence who visited kupermanadvisors.com. Companies outside those lists are not stored.';

update jasonos.connection_grants
set
  target = 'Website watch and active sequences',
  access = 'Read the Website watch list, accounts in an active sequence, and each of those companies'' visits to kupermanadvisors.com',
  evidence = 'Apollo API key in JasonOS Settings. The daily sync checks those accounts one by one. Apollo does not return a list of every company that visited. The key value is not stored here.',
  check_at = 'https://docs.apollo.io/reference/get-website-visitor-domain-aggregates',
  updated_by = 'jasonos'
where id = 'apollo-website-visitors';
