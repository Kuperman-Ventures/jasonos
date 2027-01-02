-- Let the daily traffic sync store Agency ToolBox and College Dashboard.

alter table jasonos.site_traffic_daily drop constraint site_traffic_daily_site_check;

alter table jasonos.site_traffic_daily
  add constraint site_traffic_daily_site_check
  check (site in ('ka', 'book', 'refactor', 'toolbox', 'college'));
