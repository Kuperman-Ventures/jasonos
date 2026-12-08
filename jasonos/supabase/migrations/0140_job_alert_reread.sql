-- 0140_job_alert_reread.sql
-- Clear seen-message markers so LinkedIn / Google / multi-listing alerts
-- from the last 30 days are re-harvested with the new source parsers.
-- Apply only after the new harvest code is live on production.

set search_path = jasonos, public;

delete from jasonos.job_alert_seen_messages s
where s.received_at > now() - interval '30 days'
  and (
    s.listings_found > 1
    or s.message_id in (
      select gmail_message_id from jasonos.job_opportunities
      where from_email ilike '%linkedin.com' or from_email = 'notify-noreply@google.com'
    )
  );
