-- Fresh invite times after a reply that does not lock one of the original offers.
alter table jasonos.browning_handoffs
  add column if not exists invite_slots jsonb;

alter table jasonos.browning_handoffs
  add column if not exists reply_read text;

comment on column jasonos.browning_handoffs.invite_slots is
  'Proposed Meet-invite times after reading the reply (new year, evenings, stale original offers).';

comment on column jasonos.browning_handoffs.reply_read is
  'Short reading of the reply used to pick invite times.';
