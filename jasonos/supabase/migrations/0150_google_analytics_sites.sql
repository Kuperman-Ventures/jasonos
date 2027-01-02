-- Kuperman Advisors and the book are read from Google Analytics, not the Vercel route split.

comment on table jasonos.site_traffic_daily is
  'Daily site numbers. Kuperman Advisors and the book use Google Analytics page views and users. Refactor Sprint, Agency ToolBox, and College Dashboard use Vercel visits. newsletter_signups and worksheet_downloads are request logs. cta_click, newsletter_signup_success, and worksheet_download are custom events. inquiry is a successful contact-form post.';

insert into jasonos.connection_grants (
  id, identity, hub, target, access, used_by, status, evidence, check_at, updated_by
) values (
  'google-analytics-sites',
  'Kuperman Advisors',
  'Google',
  'Analytics',
  'Read the Kuperman Advisors and AI Architect book properties',
  'JasonOS Traffic Dashboard',
  'unverified',
  'Advisors Google sign-in. Measurement ids G-19KREJ3FDK and G-F466T1P0GG. The sign-in tokens stay in user_integrations.',
  'https://analytics.google.com/',
  'jasonos'
)
on conflict (id) do nothing;
