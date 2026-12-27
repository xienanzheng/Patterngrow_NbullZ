-- The dashboard settings of each account. Run in the Supabase SQL editor; safe to run again, and it
-- leaves a table that is already there as it is.
create table if not exists public.user_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  last_symbol text,
  last_range text,
  selected_indicators text[],
  forecast_model text,
  initial_capital numeric,
  updated_at timestamptz default timezone('utc', now())
);

-- Only the backend uses it, as with the tables in features.sql.
alter table public.user_preferences enable row level security;
revoke all on public.user_preferences from anon, authenticated;
grant select, insert, update, delete on public.user_preferences to service_role;
