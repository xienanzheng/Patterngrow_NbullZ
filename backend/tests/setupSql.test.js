import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';

// These run the SQL files in a real Postgres. PGlite is not a dependency, so they are skipped unless PGLITE
// is the path of its dist/index.js:  PGLITE=/path/to/pglite/dist/index.js npx vitest run tests/setupSql.test.js
const { PGLITE } = process.env;
const sql = (file) => readFileSync(new URL(`../sql/${file}`, import.meta.url), 'utf8');

describe.skipIf(!PGLITE)('SQL for an existing database', () => {
  let db;
  const rows = async (query) => (await db.query(query)).rows;
  beforeEach(async () => {
    const { PGlite } = await import(/* @vite-ignore */ PGLITE);
    db = new PGlite();
    return () => db.close();
  });

  describe('forecast_log_model_unique.sql', () => {
    const save = (model) => db.query(
      `insert into forecast_log values ('AAPL', '2026-12-24', $1, 2) on conflict (symbol, snapshot_date, forecast_model) do update set base = excluded.base`,
      [model],
    );
    const uniqueIndexes = () => rows(`select indexrelid::regclass::text as name from pg_index where indrelid = 'forecast_log'::regclass and indisunique order by 1`);

    it.each([
      ['the name Postgres gives it', 'alter table forecast_log add unique (symbol, snapshot_date)'],
      ['another name', 'alter table forecast_log add constraint "Daily key" unique (symbol, snapshot_date)'],
      ['the columns the other way round', 'alter table forecast_log add constraint daily_key unique (snapshot_date, symbol)'],
      ['no constraint, only an index', 'create unique index "Daily index" on forecast_log (symbol, snapshot_date)'],
      ['a constraint and an index', 'alter table forecast_log add unique (symbol, snapshot_date); create unique index daily_index on forecast_log (symbol, snapshot_date)'],
    ])('removes the old rule of one forecast a day: %s', async (_name, oldRule) => {
      await db.exec(`create table forecast_log (symbol text, snapshot_date date, forecast_model text, base numeric); ${oldRule};
        insert into forecast_log values ('AAPL', '2026-12-24', 'steady', 1), ('AAPL', '2026-12-23', 'steady', 1)`);
      const before = await rows('select * from forecast_log order by snapshot_date');

      await db.exec(sql('forecast_log_model_unique.sql'));
      await db.exec(sql('forecast_log_model_unique.sql'));

      expect(await rows('select * from forecast_log order by snapshot_date')).toEqual(before);
      expect(await uniqueIndexes()).toEqual([{ name: 'forecast_log_symbol_snapshot_date_forecast_model_key' }]);
      await save('steady');
      await save('timesfm-2.5');
      expect(await rows(`select forecast_model, base::int from forecast_log where snapshot_date = '2026-12-24' order by 1`))
        .toEqual([{ forecast_model: 'steady', base: 2 }, { forecast_model: 'timesfm-2.5', base: 2 }]);
    });

    it('leaves every other index alone', async () => {
      await db.exec(`create table forecast_log (id int primary key, symbol text, snapshot_date date, forecast_model text, base numeric);
        create index plain on forecast_log (symbol, snapshot_date);
        create unique index other_columns on forecast_log (symbol, id);
        create unique index three on forecast_log (symbol, snapshot_date, lower(forecast_model));
        create unique index expression on forecast_log (lower(symbol), id)`);
      await db.exec(sql('forecast_log_model_unique.sql'));
      expect((await rows(`select indexname from pg_indexes where tablename = 'forecast_log' order by 1`)).map((row) => row.indexname))
        .toEqual(['expression', 'forecast_log_pkey', 'forecast_log_symbol_snapshot_date_forecast_model_key', 'other_columns', 'plain', 'three']);
    });
  });

  describe('ticker_metadata_fund_symbols.sql', () => {
    const list = () => rows('select * from ticker_metadata order by symbol');
    const fill = (symbols) => db.exec(`create table ticker_metadata (symbol text primary key, name text);
      insert into ticker_metadata values ${symbols.map((symbol) => `('${symbol}', 'row of ${symbol}')`).join(', ')}`);

    it('renames ^QQQ, and removes ^SPY where SPY has a row', async () => {
      await fill(['^SPY', 'SPY', '^QQQ', '^GSPC']);
      await db.exec(sql('ticker_metadata_fund_symbols.sql'));
      await db.exec(sql('ticker_metadata_fund_symbols.sql'));
      expect(await list()).toEqual([
        { symbol: 'QQQ', name: 'row of ^QQQ' }, { symbol: 'SPY', name: 'row of SPY' }, { symbol: '^GSPC', name: 'row of ^GSPC' },
      ].sort((a, b) => (a.symbol < b.symbol ? -1 : 1)));
    });

    it('does nothing without the table', async () => {
      await db.exec(sql('ticker_metadata_fund_symbols.sql'));
      expect(await rows(`select to_regclass('ticker_metadata') as found`)).toEqual([{ found: null }]);
    });

    it.each(['on delete cascade on update cascade', 'on delete set null', ''])('stops before it can touch a linked table (%s)', async (action) => {
      await fill(['^SPY', 'SPY', '^QQQ']);
      await db.exec(`create table notes (symbol text references ticker_metadata (symbol) ${action}, body text);
        insert into notes values ('^SPY', 'mine'), ('^QQQ', 'mine too')`);
      const before = [await list(), await rows('select * from notes order by body')];
      await expect(db.exec(sql('ticker_metadata_fund_symbols.sql'))).rejects.toThrow('Nothing was changed: the table notes is linked to ticker_metadata');
      expect([await list(), await rows('select * from notes order by body')]).toEqual(before);
    });

    it('has no reason to stop when there is nothing to rename', async () => {
      await fill(['SPY', 'QQQ']);
      await db.exec(`create table notes (symbol text references ticker_metadata (symbol) on delete cascade); insert into notes values ('SPY')`);
      const before = await list();
      await db.exec(sql('ticker_metadata_fund_symbols.sql'));
      expect([await list(), await rows('select * from notes')]).toEqual([before, [{ symbol: 'SPY' }]]);
    });
  });
});
