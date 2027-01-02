-- 0141_job_alert_parse_note.sql
-- Per-message harvest diagnostics for Job Alerts parsers.

set search_path = jasonos, public;
alter table jasonos.job_alert_seen_messages add column if not exists parse_note text;
