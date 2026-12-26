-- Results of the daily model job (jobs/daily). Run in the Supabase SQL editor; safe to run again.
-- The job writes with the service key and the site reads with it. Nobody else has access.

-- One forecast per symbol, price date and model. as_of is the exchange date of the last finished
-- daily bar, not the day the job ran. points is 60 trading days of
-- {"date", "value", "lower", "upper"}: the median and the 80% band.
create table if not exists public.model_forecasts (
  symbol text not null,
  as_of date not null,
  model text not null,
  last_close numeric not null,
  points jsonb not null,
  generated_at timestamptz not null default now(),
  primary key (symbol, as_of, model)
);

-- Mean of P(positive) - P(negative) over the last week's headlines.
-- sentiment is null when there were fewer than 3. The two dates say when the oldest and the
-- newest of them were published: a feed of at most 20 can cover a week or a single day.
create table if not exists public.news_sentiment (
  symbol text not null,
  as_of date not null,
  sentiment numeric check (sentiment between -1 and 1),
  article_count integer not null check (article_count >= 0),
  first_headline timestamptz,
  last_headline timestamptz,
  model text not null,
  generated_at timestamptz not null default now(),
  primary key (symbol, as_of)
);

-- For a table made before the two dates were added.
alter table public.news_sentiment add column if not exists first_headline timestamptz;
alter table public.news_sentiment add column if not exists last_headline timestamptz;

-- Row-level security with no policies blocks the public keys. The grants are spelled out because
-- Supabase is ending automatic grants on new tables.
alter table public.model_forecasts enable row level security;
alter table public.news_sentiment enable row level security;
revoke all on public.model_forecasts, public.news_sentiment from anon, authenticated;
grant select, insert, update, delete on public.model_forecasts, public.news_sentiment to service_role;
