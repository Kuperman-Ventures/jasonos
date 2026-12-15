-- Daily Vercel Web Analytics for the three Kuperman Ventures sites.
-- Service-role only, same isolation as the rest of jasonos.

set search_path = jasonos, public;

create table if not exists jasonos.site_traffic_daily (
  id bigint generated always as identity primary key,
  day date not null,
  site text not null check (site in ('ka', 'book', 'refactor')),
  metric text not null check (metric in ('visitors', 'pageviews')),
  dimension text not null check (dimension in (
    'total', 'referrer', 'utm_source', 'utm_medium', 'utm_campaign', 'route'
  )),
  key text not null,
  value integer not null check (value >= 0),
  fetched_at timestamptz not null default now(),
  unique (day, site, metric, dimension, key)
);

comment on table jasonos.site_traffic_daily is
  'Daily Vercel Web Analytics. ka is kupermanadvisors.com, book is theaiarchitectbook.com, refactor is refactorsprint.com.';

alter table jasonos.site_traffic_daily enable row level security;

revoke all on table jasonos.site_traffic_daily from anon, authenticated;
grant all on table jasonos.site_traffic_daily to service_role;
grant usage, select on sequence jasonos.site_traffic_daily_id_seq to service_role;

-- Register the analytics token. The token value stays in Vercel env, not here.
-- The register has no "active" status; in_use is the status for a grant something uses.
insert into jasonos.connection_grants (
  id,
  identity,
  hub,
  target,
  access,
  used_by,
  status,
  evidence,
  check_at,
  verified_on,
  updated_by
) values (
  'vercel-web-analytics-kuperman-ventures',
  'Kuperman Ventures',
  'Vercel',
  'Web Analytics',
  'Web Analytics read, Kuperman Ventures team',
  'JasonOS Traffic Dashboard',
  'in_use',
  'VERCEL_ANALYTICS_TOKEN on the JasonOS Vercel project. The token value is not stored in this register.',
  'https://vercel.com/account/settings/tokens',
  current_date,
  'jasonos'
)
on conflict (id) do update set
  identity = excluded.identity,
  hub = excluded.hub,
  target = excluded.target,
  access = excluded.access,
  used_by = excluded.used_by,
  status = excluded.status,
  evidence = excluded.evidence,
  check_at = excluded.check_at,
  verified_on = excluded.verified_on,
  updated_by = excluded.updated_by;
