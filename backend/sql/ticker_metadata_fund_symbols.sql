-- For an existing database. Run in the Supabase SQL editor; safe to run again, and it does nothing without the table.
-- The table was filled with ^SPY and ^QQQ, which have no prices. The funds are SPY and QQQ.
-- Where the plain ticker already has a row, that row stays and the one with ^ is removed.

do $$
begin
  if to_regclass('public.ticker_metadata') is null then
    return;
  end if;

  update public.ticker_metadata as old
  set symbol = substr(old.symbol, 2)
  where old.symbol in ('^SPY', '^QQQ')
    and not exists (select 1 from public.ticker_metadata as kept where kept.symbol = substr(old.symbol, 2));

  delete from public.ticker_metadata where symbol in ('^SPY', '^QQQ');
end
$$;
