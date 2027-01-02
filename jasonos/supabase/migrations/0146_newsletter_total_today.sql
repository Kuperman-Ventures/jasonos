-- subscribers_total is the active count on the day it was fetched.
-- Later syncs update today only. beehiiv has no unsubscribe date, so earlier days stay as recorded.

comment on table jasonos.newsletter_daily is
  'Lossless list size from beehiiv. subscribers_total is how many are active on the day it was fetched. Later syncs write that number for today only and leave earlier days unchanged, because beehiiv does not return the day someone unsubscribed. subscribers_new counts subscriptions created that day. subscribers_unsubscribed stays empty for the same reason.';
