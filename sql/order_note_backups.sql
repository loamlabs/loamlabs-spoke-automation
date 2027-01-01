-- NOTE-BACKUPS: one row per order note change made from the ops dashboard. Holds the note before and after, so the last change can be undone.
-- Order notes can contain text the customer wrote, so only the server key (service role) may read or write the table.
create table if not exists public.order_note_backups (
  id           bigint generated always as identity primary key,
  order_id     text not null,
  note_before  text not null,
  note_written text not null,
  applied      boolean not null default false,  -- true once Shopify accepted the write
  restored_at  timestamptz,                     -- set when Undo put note_before back
  created_at   timestamptz not null default now()
);
create index if not exists order_note_backups_order on public.order_note_backups (order_id, id desc);
alter table public.order_note_backups enable row level security;
revoke all on public.order_note_backups from anon, authenticated;
