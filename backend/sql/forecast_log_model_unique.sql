-- Align existing forecast_log tables with the backend upsert conflict target.
-- Existing data is safe: the old two-column rule already prevented duplicates
-- for the new three-column key. The old rule is found by its columns, because
-- its name can differ and it can be an index without a constraint.
do $$
declare
  old_rule record;
begin
  for old_rule in
    select i.indexrelid::regclass as index_name, c.conname
    from pg_index i
    left join pg_constraint c
      on c.conindid = i.indexrelid and c.conrelid = i.indrelid and c.contype in ('p', 'u')
    where i.indrelid = 'public.forecast_log'::regclass
      and i.indisunique
      and i.indnkeyatts = 2
      and (pg_get_indexdef(i.indexrelid, 1, true), pg_get_indexdef(i.indexrelid, 2, true))
        in (('symbol', 'snapshot_date'), ('snapshot_date', 'symbol'))
  loop
    if old_rule.conname is null then
      execute format('drop index %s', old_rule.index_name);
    else
      execute format('alter table public.forecast_log drop constraint %I', old_rule.conname);
    end if;
  end loop;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'forecast_log_symbol_snapshot_date_forecast_model_key'
      and conrelid = 'public.forecast_log'::regclass
  ) then
    alter table public.forecast_log
      add constraint forecast_log_symbol_snapshot_date_forecast_model_key
      unique (symbol, snapshot_date, forecast_model);
  end if;
end
$$;
