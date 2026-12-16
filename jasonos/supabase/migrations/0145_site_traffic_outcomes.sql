-- Outcome numbers beside the existing daily traffic rows.
-- Service-role only. Tokens stay in Vercel env, not in these tables.

alter table jasonos.site_traffic_daily
  drop constraint site_traffic_daily_metric_check;

alter table jasonos.site_traffic_daily
  add constraint site_traffic_daily_metric_check
  check (metric in (
    'visitors',
    'pageviews',
    'newsletter_signups',
    'worksheet_downloads',
    'cta_click',
    'newsletter_signup_success',
    'worksheet_download',
    'inquiry'
  ));

alter table jasonos.site_traffic_daily
  drop constraint site_traffic_daily_dimension_check;

alter table jasonos.site_traffic_daily
  add constraint site_traffic_daily_dimension_check
  check (dimension in (
    'total',
    'referrer',
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'route',
    'label',
    'page',
    'file'
  ));

comment on table jasonos.site_traffic_daily is
  'Daily site numbers. Visitors and pageviews are Vercel visits. newsletter_signups and worksheet_downloads are request logs. cta_click, newsletter_signup_success, and worksheet_download are Vercel custom events. inquiry is a successful contact-form post.';

create table if not exists jasonos.newsletter_daily (
  day date primary key,
  subscribers_total integer check (subscribers_total is null or subscribers_total >= 0),
  subscribers_new integer not null default 0 check (subscribers_new >= 0),
  subscribers_unsubscribed integer check (subscribers_unsubscribed is null or subscribers_unsubscribed >= 0),
  fetched_at timestamptz not null default now()
);

comment on table jasonos.newsletter_daily is
  'Lossless list size from beehiiv. subscribers_total is how many are active at fetch time, written on each day in the window because beehiiv has no historical snapshot. subscribers_new counts subscriptions created that day. subscribers_unsubscribed stays empty because beehiiv does not return the day someone unsubscribed.';

create table if not exists jasonos.newsletter_issues (
  post_id text primary key,
  title text not null,
  sent_at timestamptz,
  recipients integer not null default 0 check (recipients >= 0),
  opens integer not null default 0 check (opens >= 0),
  unique_opens integer not null default 0 check (unique_opens >= 0),
  clicks integer not null default 0 check (clicks >= 0),
  unique_clicks integer not null default 0 check (unique_clicks >= 0),
  web_views integer not null default 0 check (web_views >= 0),
  utm_campaign text not null,
  fetched_at timestamptz not null default now()
);

comment on table jasonos.newsletter_issues is
  'Published Lossless issues. utm_campaign is the send date in America/New_York (YYYY-MM-DD), not the campaign string beehiiv stores on the post.';

create table if not exists jasonos.site_visitor_companies (
  day date not null,
  company_name text not null default '',
  domain text not null,
  industry text,
  employee_count text,
  pages_viewed integer check (pages_viewed is null or pages_viewed >= 0),
  first_seen timestamptz,
  last_seen timestamptz,
  apollo_account_id text,
  fetched_at timestamptz not null default now(),
  unique (day, domain)
);

comment on table jasonos.site_visitor_companies is
  'Companies Apollo says visited the marketing sites. The documented Apollo API looks up one known company. It does not list visitors, so this table stays empty until that list exists.';

alter table jasonos.newsletter_daily enable row level security;
alter table jasonos.newsletter_issues enable row level security;
alter table jasonos.site_visitor_companies enable row level security;

revoke all on table jasonos.newsletter_daily from anon, authenticated;
revoke all on table jasonos.newsletter_issues from anon, authenticated;
revoke all on table jasonos.site_visitor_companies from anon, authenticated;

grant all on table jasonos.newsletter_daily to service_role;
grant all on table jasonos.newsletter_issues to service_role;
grant all on table jasonos.site_visitor_companies to service_role;

-- Keys are not stored. unverified until a sync succeeds.
insert into jasonos.connection_grants (
  id, identity, hub, target, access, used_by, status, evidence, check_at, updated_by
) values
(
  'beehiiv-lossless',
  'Kuperman Ventures',
  'beehiiv',
  'Lossless',
  'Read subscriptions and post stats',
  'JasonOS Traffic Dashboard',
  'unverified',
  'BEEHIIV_API_KEY on the JasonOS Vercel project. Publication pub_0205f3aa-a5f4-4a1b-8eee-01e77cf16afc. The key value is not stored here.',
  'https://app.beehiiv.com/settings/workspace/api',
  'jasonos'
),
(
  'apollo-website-visitors',
  'Kuperman Ventures',
  'Apollo',
  'Website visitors',
  'Read website visitor companies',
  'JasonOS Traffic Dashboard',
  'unverified',
  'APOLLO_API_KEY on the JasonOS Vercel project. Apollo documents a lookup for one company you already know, not a list of companies that visited the site. The key value is not stored here.',
  'https://docs.apollo.io/reference/website-visitors',
  'jasonos'
)
on conflict (id) do nothing;
