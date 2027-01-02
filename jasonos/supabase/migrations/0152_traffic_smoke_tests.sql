-- Label Agency ToolBox smoke-test runs on the traffic dashboard.
-- These runs are stored beside visitor rows. They are not visitor counts.
-- The GTM Tools read key stays in Settings, not in this table.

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
    'inquiry',
    'smoke_test'
  ));

comment on table jasonos.site_traffic_daily is
  'Daily site numbers. Visitors and pageviews are Vercel visits or Google Analytics page views. newsletter_signups and worksheet_downloads are request logs. cta_click, newsletter_signup_success, and worksheet_download are custom events. inquiry is a successful contact-form post. smoke_test counts Agency ToolBox automated smoke-test runs. Those runs are labeled separately and are not added to the visitor count.';

insert into jasonos.connection_grants (
  id, identity, hub, target, access, used_by, status, evidence, check_at, updated_by
) values (
  'gtmtools-smoke-tests',
  'Kuperman Ventures',
  'GTM Tools',
  'Smoke-test run log',
  'Read smoke-test run results',
  'JasonOS Traffic Dashboard',
  'unverified',
  'JasonOS reads gtm_event_log rows named smoke-test:run. The database key stays in Settings and is not stored in this register.',
  'https://gtmtools.io',
  current_date,
  'jasonos'
)
on conflict (id) do nothing;
