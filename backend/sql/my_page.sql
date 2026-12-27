-- My page: each reader's own predictions, and the settings that belong to the account. Run in the
-- Supabase SQL editor after user_preferences.sql; safe to run again, and it keeps every saved row.

-- One row per call that a stock goes up or down. A call is never edited: it can be withdrawn, and it
-- gets its result (outcome to graded_at) when it is due. price_date is the exchange day of start_price,
-- and target_date is horizon trading days later. second_opinion is what the TimesFM model said when the
-- call was made, empty if it had nothing.
create table if not exists public.user_predictions (
  id uuid default gen_random_uuid() primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  symbol text not null,
  direction text not null check (direction in ('up', 'down')),
  horizon integer not null check (horizon in (5, 20, 60)),
  price_date date not null,
  start_price numeric not null check (start_price > 0),
  target_date date not null,
  note text check (char_length(note) <= 280),
  second_opinion text check (second_opinion in ('up', 'down')),
  created_at timestamptz not null default now(),
  withdrawn_at timestamptz,
  outcome text check (outcome in ('right', 'wrong', 'unchanged')),
  actual_price numeric,
  actual_date date,
  change_percent numeric,
  graded_at timestamptz
);
-- One open call per stock and horizon. Withdrawn and graded calls stay as the record.
create unique index if not exists user_predictions_open_idx on public.user_predictions (user_id, symbol, horizon)
  where withdrawn_at is null and graded_at is null;
create index if not exists user_predictions_user_idx on public.user_predictions (user_id, created_at desc);

-- Row-level security with no policies blocks the public keys. The grants are spelled out because
-- Supabase is ending automatic grants on new tables. This comes before the change below, which stops without
-- user_preferences.
alter table public.user_predictions enable row level security;
revoke all on public.user_predictions from anon, authenticated;
grant select, insert, update, delete on public.user_predictions to service_role;

-- Empty until the reader chooses something or opens My page. second_opinion is whether the TimesFM view is
-- shown. previous_seen_at is the end of the visit before this one, where "since your last visit" starts.
alter table public.user_preferences
  add column if not exists horizon_days smallint check (horizon_days in (5, 20, 60)),
  add column if not exists second_opinion boolean,
  add column if not exists strategy text,
  add column if not exists score_weights jsonb,
  add column if not exists last_seen_at timestamptz,
  add column if not exists previous_seen_at timestamptz;
