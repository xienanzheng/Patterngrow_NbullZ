-- Broker connections with sealed credentials, and the orders sent through them. Run features.sql first,
-- then this in the Supabase SQL editor; safe to run again, and it leaves the rows that are there as they are.

-- key_id and secret_key are the plain-text Alpaca keys of an earlier version. The backend moves them into
-- credentials, sealed, the next time it uses them, and writes nothing to them any more.
-- token_version goes up each time the credentials are renewed, and refresh_lease_until keeps two requests from
-- renewing them at the same moment. sign_in_ends_at is when the reader has to sign in at the broker again.
alter table public.broker_connections
  add column if not exists credentials text,
  add column if not exists label text,
  add column if not exists needs_sign_in boolean not null default false,
  add column if not exists updated_at timestamptz,
  add column if not exists token_version integer not null default 0,
  add column if not exists refresh_lease_until timestamptz,
  add column if not exists sign_in_ends_at timestamptz,
  alter column key_id drop not null,
  alter column secret_key drop not null;

-- A connection that holds neither could never be opened. "not valid" leaves the rows that are there unchecked, so an
-- old one like that does not stop this script.
alter table public.broker_connections drop constraint if exists broker_connections_credentials_check;
alter table public.broker_connections add constraint broker_connections_credentials_check
  check (credentials is not null or (key_id is not null and secret_key is not null)) not valid;

-- A sign-in at a broker that has been started and not finished: one use, for a few minutes.
create table if not exists public.broker_oauth_states (
  state_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  broker text not null,
  sealed text not null,
  expires_at timestamptz not null
);

-- This site's own registration at a broker, one for each address the broker sends the reader back to.
create table if not exists public.broker_oauth_clients (
  broker text not null,
  redirect_uri text not null,
  sealed text not null,
  created_at timestamptz not null default now(),
  primary key (broker, redirect_uri)
);

-- Every order, stored as a preview before it can be sent. sealed_ref is what the broker needs to place it, or
-- to answer the question in message that it asked first. question_id is new for each question, so that a yes to
-- one is never taken for a yes to the next.
create table if not exists public.broker_orders (
  id uuid default gen_random_uuid() primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  broker text not null,
  account_id text not null,
  account_name text,
  is_paper boolean not null,
  symbol text not null,
  instrument jsonb not null,
  side text not null check (side in ('buy', 'sell')),
  quantity numeric not null check (quantity > 0),
  order_type text not null check (order_type in ('limit', 'market')),
  limit_price numeric,
  price numeric not null,
  value numeric not null,
  fees numeric,
  sealed_ref text,
  status text not null check (status in ('previewed', 'sending', 'sent', 'waiting', 'question', 'drafted', 'refused', 'unknown')),
  message text,
  question_id uuid,
  broker_order_id text,
  url text,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  confirmed_at timestamptz,
  updated_at timestamptz,
  check (order_type <> 'limit' or limit_price is not null)
);
create index if not exists broker_orders_user_idx on public.broker_orders (user_id, created_at desc);

-- Only the backend uses these tables, as with the ones in features.sql.
alter table public.broker_oauth_states enable row level security;
alter table public.broker_oauth_clients enable row level security;
alter table public.broker_orders enable row level security;
revoke all on public.broker_connections, public.broker_oauth_states, public.broker_oauth_clients, public.broker_orders
  from anon, authenticated;
grant select, insert, update, delete on public.broker_connections, public.broker_oauth_states, public.broker_oauth_clients, public.broker_orders
  to service_role;
