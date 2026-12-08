-- 0139_job_opportunity_triage.sql
-- Location + source parser fields, and triage status for Job Alerts listings.

set search_path = jasonos, public;

alter table jasonos.job_opportunities
  add column if not exists location text,
  add column if not exists parser text,
  add column if not exists status text not null default 'new',
  add column if not exists status_changed_at timestamptz,
  add column if not exists snoozed_until date,
  add column if not exists todo_id uuid references jasonos.todos(id) on delete set null;

do $$ begin
  alter table jasonos.job_opportunities
    add constraint job_opportunities_status_chk
    check (status in ('new', 'pursuing', 'snoozed', 'passed'));
exception when duplicate_object then null; end $$;

comment on column jasonos.job_opportunities.parser is
  'Source parser that produced title/company/location: linkedin, google. Null = subject or generic HTML path.';

create index if not exists job_opportunities_job_url_idx
  on jasonos.job_opportunities (job_url) where job_url is not null;
