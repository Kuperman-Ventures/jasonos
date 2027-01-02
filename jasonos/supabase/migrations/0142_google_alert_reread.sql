-- 0142_google_alert_reread.sql
-- Re-read Google job alerts from the last 30 days with the via-line parser.
-- Apply only after the new harvest code is live on production.

set search_path = jasonos, public;
delete from jasonos.job_alert_seen_messages s
where s.received_at > now() - interval '30 days'
  and s.message_id in (
    select gmail_message_id from jasonos.job_opportunities
    where from_email = 'notify-noreply@google.com'
  );
