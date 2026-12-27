-- Product-suite tables. Run in the Supabase SQL editor; safe to run again, which adds what is new.
-- The backend uses the service-role key (bypasses RLS), but RLS is enabled
-- anyway so anon/authenticated Postgrest access stays locked down.

-- F3: replaceable forecast snapshot (one row per symbol, model and price date).
-- snapshot_date is the exchange day of the last price used; rows saved before
-- December 2026 have the UTC day of the request instead. Later eligible requests
-- overwrite this key. This is not a per-request audit trail; created_at is the
-- original insertion time, not the replacement time.
create table if not exists public.forecast_log (
  id uuid default gen_random_uuid() primary key,
  symbol text not null,
  snapshot_date date not null,
  last_close numeric not null,
  forecast_model text not null,
  horizon integer not null,
  base numeric not null,
  lower numeric,
  upper numeric,
  conviction_score numeric,
  conviction_label text,
  prob_up numeric,
  created_at timestamptz default timezone('utc', now()),
  unique (symbol, snapshot_date, forecast_model)
);
alter table public.forecast_log enable row level security;

-- F4: alert rules + triggered events
create table if not exists public.alerts (
  id uuid default gen_random_uuid() primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  symbol text not null,
  rule_type text not null check (rule_type in ('price_above', 'price_below', 'rsi_overbought', 'rsi_oversold', 'conviction_flip')),
  threshold numeric,
  active boolean default true,
  last_state text,
  last_triggered_at timestamptz,
  created_at timestamptz default timezone('utc', now())
);
create index if not exists alerts_user_idx on public.alerts (user_id);
create index if not exists alerts_active_idx on public.alerts (active) where active;
alter table public.alerts enable row level security;

create table if not exists public.alert_events (
  id uuid default gen_random_uuid() primary key,
  alert_id uuid not null references public.alerts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  symbol text not null,
  rule_type text not null,
  message text not null,
  seen boolean default false,
  triggered_at timestamptz default timezone('utc', now())
);
create index if not exists alert_events_user_idx on public.alert_events (user_id, seen);
alter table public.alert_events enable row level security;

-- F7: Alpaca broker connections (paper trading credentials per user)
create table if not exists public.broker_connections (
  id uuid default gen_random_uuid() primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  broker text not null default 'alpaca',
  key_id text not null,
  secret_key text not null,
  is_paper boolean not null default true,
  created_at timestamptz default timezone('utc', now()),
  unique (user_id, broker)
);
create index if not exists broker_connections_user_idx on public.broker_connections (user_id);
alter table public.broker_connections enable row level security;

-- F6: portfolio positions
create table if not exists public.positions (
  id uuid default gen_random_uuid() primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  symbol text not null,
  shares numeric not null check (shares > 0),
  cost_basis numeric not null check (cost_basis > 0),
  opened_at date default current_date,
  created_at timestamptz default timezone('utc', now())
);
-- Last edit of shares or cost; empty until the first one. Splits after it get a notice.
alter table public.positions add column if not exists updated_at timestamptz;
create index if not exists positions_user_idx on public.positions (user_id);
alter table public.positions enable row level security;

-- Only the backend uses these tables. Row-level security with no policies hides every row from the public
-- keys but does not cover TRUNCATE, and a new table no longer gets the backend's grants by itself.
revoke all on public.forecast_log, public.alerts, public.alert_events, public.broker_connections, public.positions
  from anon, authenticated;
grant select, insert, update, delete on public.forecast_log, public.alerts, public.alert_events, public.broker_connections, public.positions
  to service_role;
