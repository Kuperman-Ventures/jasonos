-- Live default rubric is read and written only by the service role.
-- Turn on row security so a future grant cannot expose the singleton row.
-- No policies: anon and authenticated already cannot use the jasonos schema,
-- and service_role bypasses row security.

alter table jasonos.live_defaults enable row level security;
