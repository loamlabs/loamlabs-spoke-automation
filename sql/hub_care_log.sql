-- HUB-CARE: one row per order that was handled. The row is what keeps an order from ever being emailed twice. No name or email address is stored.
create table if not exists public.hub_care_log (
  order_id     text primary key,
  order_number text,
  rule_id      text not null,
  status       text not null,          -- sending | sent | failed | skipped
  reason       text,
  created_at   timestamptz not null default now()
);
-- only the server key (service role) may read or write it
alter table public.hub_care_log enable row level security;
revoke all on public.hub_care_log from anon, authenticated;
