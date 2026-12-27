-- For an existing database. Run in the Supabase SQL editor; safe to run again, and it does nothing without the table.
-- The table was filled with ^SPY and ^QQQ, which have no prices. The funds are SPY and QQQ.
-- Where the plain ticker already has a row, that row stays and the one with ^ is removed.
-- If another table has a foreign key to this one, it stops: the change could carry over to that table's rows.

do $$
declare
  linked_table regclass;
begin
  if to_regclass('public.ticker_metadata') is null then
    return;
  end if;
  if not exists (select 1 from public.ticker_metadata where symbol in ('^SPY', '^QQQ')) then
    return;
  end if;

  select conrelid::regclass into linked_table
  from pg_constraint
  where contype = 'f' and confrelid = 'public.ticker_metadata'::regclass
  limit 1;
  if linked_table is not null then
    raise exception 'Nothing was changed: the table % is linked to ticker_metadata, so renaming or removing ^SPY and ^QQQ could change its rows too.', linked_table;
  end if;

  update public.ticker_metadata as old
  set symbol = substr(old.symbol, 2)
  where old.symbol in ('^SPY', '^QQQ')
    and not exists (select 1 from public.ticker_metadata as kept where kept.symbol = substr(old.symbol, 2));

  delete from public.ticker_metadata where symbol in ('^SPY', '^QQQ');
end
$$;
