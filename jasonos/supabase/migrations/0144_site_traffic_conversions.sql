-- Newsletter signups and worksheet downloads sit beside visitors and pageviews.
-- Same service-role table. Refactor Sprint does not use these metrics.

alter table jasonos.site_traffic_daily
  drop constraint site_traffic_daily_metric_check;

alter table jasonos.site_traffic_daily
  add constraint site_traffic_daily_metric_check
  check (metric in (
    'visitors',
    'pageviews',
    'newsletter_signups',
    'worksheet_downloads'
  ));

comment on table jasonos.site_traffic_daily is
  'Daily site numbers. Visitors and pageviews come from Vercel Web Analytics. newsletter_signups are successful Lossless form posts. worksheet_downloads are PDF downloads under /downloads. ka is kupermanadvisors.com, book is theaiarchitectbook.com, refactor is refactorsprint.com.';
