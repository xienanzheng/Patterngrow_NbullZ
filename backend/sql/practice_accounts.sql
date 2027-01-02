-- The strategy that trades by itself with pretend money, on the Trading page. Run in the Supabase SQL editor; safe to
-- run again, and it keeps every saved row.

-- One account for each reader, all of it in state: a pot of money for each stock, every trade and the value after each
-- trading day. version goes up with every change, so that two runs at the same moment cannot both count.
create table if not exists public.practice_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  started_at timestamptz not null default now(),
  state jsonb not null,
  version integer not null default 0
);

-- Only the backend uses this table, as with the one in my_page.sql.
alter table public.practice_accounts enable row level security;
revoke all on public.practice_accounts from anon, authenticated;
grant select, insert, update, delete on public.practice_accounts to service_role;
