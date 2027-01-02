import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// These run the SQL files in a real Postgres. PGlite is not a dependency, so they are skipped unless PGLITE
// is the path of its dist/index.js:  PGLITE=/path/to/pglite/dist/index.js npx vitest run tests/setupSql.test.js
const { PGLITE } = process.env;
const sql = (file) => readFileSync(new URL(`../sql/${file}`, import.meta.url), 'utf8');

// Every test starts its own Postgres, which takes longer than the usual five seconds on a busy computer.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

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

  describe('user_preferences.sql', () => {
    const user = '0a1b2c3d-0000-4000-8000-000000000001';

    it('makes a table that takes what the site saves, and is closed to the public keys', async () => {
      await db.exec(`create schema auth; create table auth.users (id uuid primary key); insert into auth.users values ('${user}');
        create role anon; create role authenticated; create role service_role`);
      await db.exec(sql('user_preferences.sql'));
      const row = {
        user_id: user, last_symbol: 'BRK-B', last_range: '1y', selected_indicators: ['sma', 'rsi'], forecast_model: 'steady', initial_capital: 25000,
        updated_at: '2026-12-26T12:00:00Z',
      };
      // What PostgREST does with the JSON of an upsert.
      await db.query('insert into user_preferences select * from json_populate_record(null::user_preferences, $1)', [JSON.stringify(row)]);
      await db.exec(sql('user_preferences.sql'));
      expect(await rows('select last_symbol, selected_indicators, initial_capital::int as capital from user_preferences'))
        .toEqual([{ last_symbol: 'BRK-B', selected_indicators: ['sma', 'rsi'], capital: 25000 }]);
      expect(await rows(`select grantee::text, count(*)::int as rights from information_schema.role_table_grants
        where table_name = 'user_preferences' and grantee in ('anon', 'authenticated', 'service_role') group by 1`)).toEqual([{ grantee: 'service_role', rights: 4 }]);
      await db.exec('set role anon');
      await expect(db.query('select * from user_preferences')).rejects.toThrow('permission denied');
    });
  });

  describe('my_page.sql', () => {
    const user = '0a1b2c3d-0000-4000-8000-000000000001';
    const other = '0a1b2c3d-0000-4000-8000-000000000002';
    const call = {
      user_id: user, symbol: 'BRK-B', direction: 'up', horizon: 20, price_date: '2026-12-24', start_price: 500, target_date: '2027-01-26',
    };
    const insert = (table, row) => {
      const columns = Object.keys(row);
      return db.query(`insert into ${table} (${columns}) values (${columns.map((_, i) => `$${i + 1}`)}) returning *`, Object.values(row));
    };
    const save = async (changes) => (await insert('user_predictions', { ...call, ...changes })).rows[0];

    // Supabase has given new tables to the public keys by itself, so the script has to take that back.
    beforeEach(async () => {
      await db.exec(`create schema auth; create table auth.users (id uuid primary key); insert into auth.users values ('${user}'), ('${other}');
        create role anon; create role authenticated; create role service_role bypassrls;
        alter default privileges in schema public grant all on tables to anon, authenticated`);
      await db.exec(sql('user_preferences.sql'));
    });

    it('runs again without a change, and keeps the settings that are there', async () => {
      await insert('user_preferences', { user_id: user, last_symbol: 'BRK-B', last_range: '1y', initial_capital: 25000 });
      const [before] = await rows('select * from user_preferences');
      const added = { horizon_days: null, second_opinion: null, strategy: null, score_weights: null, last_seen_at: null, previous_seen_at: null };
      const rules = () => rows(`select conrelid::regclass::text as name, conname, pg_get_constraintdef(oid) as rule from pg_constraint
        where connamespace = 'public'::regnamespace order by 1, 2`);

      await db.exec(sql('my_page.sql'));
      expect(await rows('select * from user_preferences')).toEqual([{ ...before, ...added }]);
      const saved = await save();
      const firstRules = await rules();

      await db.exec(sql('my_page.sql'));
      expect(await rows('select * from user_preferences')).toEqual([{ ...before, ...added }]);
      expect(await rows('select * from user_predictions')).toEqual([saved]);
      expect(await rules()).toEqual(firstRules);
    });

    it('has secured the calls when it stops for want of user_preferences', async () => {
      await db.exec('drop table user_preferences');
      const statements = sql('my_page.sql').replace(/--.*/g, '').split(';');
      const run = async () => { for (const statement of statements) await db.exec(statement); };
      await expect(run()).rejects.toThrow('relation "public.user_preferences" does not exist');
      expect(await rows(`select relrowsecurity as secured from pg_class where oid = 'user_predictions'::regclass`)).toEqual([{ secured: true }]);
      expect(await rows(`select grantee::text from information_schema.role_table_grants
        where table_name = 'user_predictions' and grantee in ('anon', 'authenticated')`)).toEqual([]);
    });

    it('takes the new settings, with a horizon of 5, 20 or 60 days', async () => {
      await db.exec(sql('my_page.sql'));
      const settings = {
        horizon_days: 60, second_opinion: false, strategy: 'steady', score_weights: { rsi: 2 },
        last_seen_at: new Date('2026-12-26T12:00:00Z'), previous_seen_at: new Date('2026-12-25T12:00:00Z'),
      };
      await insert('user_preferences', { user_id: user, ...settings });
      expect(await rows(`select ${Object.keys(settings)} from user_preferences`)).toEqual([settings]);
      for (const days of [5, 20]) await db.query('update user_preferences set horizon_days = $1', [days]);
      await expect(db.query('update user_preferences set horizon_days = 7')).rejects.toThrow('violates check constraint');
    });

    it('fills in the id and the time of a call, and leaves its result empty', async () => {
      await db.exec(sql('my_page.sql'));
      const { id, created_at: createdAt, ...rest } = await save();
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(createdAt).toBeInstanceOf(Date);
      expect(rest).toEqual({
        ...call, price_date: new Date('2026-12-24'), start_price: '500', target_date: new Date('2027-01-26'), note: null, second_opinion: null,
        withdrawn_at: null, outcome: null, actual_price: null, actual_date: null, change_percent: null, graded_at: null,
      });
    });

    it.each(['withdrawn_at', 'graded_at'])('holds one open call per stock and horizon, until %s is set', async (closed) => {
      await db.exec(sql('my_page.sql'));
      const first = await save();
      await expect(save({ direction: 'down' })).rejects.toThrow('duplicate key value violates unique constraint');
      await save({ horizon: 5 });
      await save({ symbol: 'KO' });
      await save({ user_id: other });
      await db.query(`update user_predictions set ${closed} = now() where id = $1`, [first.id]);
      await save({ direction: 'down' });
      expect(await rows(`select direction, ${closed} is null as still_open from user_predictions
        where user_id = '${user}' and symbol = 'BRK-B' and horizon = 20 order by 1`))
        .toEqual([{ direction: 'down', still_open: true }, { direction: 'up', still_open: false }]);
    });

    it.each([
      ['direction', 'sideways'], ['horizon', 7], ['start_price', 0], ['note', 'x'.repeat(281)], ['second_opinion', 'flat'], ['outcome', 'maybe'],
    ])('refuses a call with a wrong %s', async (column, value) => {
      await db.exec(sql('my_page.sql'));
      await expect(save({ [column]: value })).rejects.toThrow('violates check constraint');
    });

    it('takes every horizon and result, and a note of 280 characters', async () => {
      await db.exec(sql('my_page.sql'));
      const calls = [
        { horizon: 5, direction: 'up', second_opinion: 'up', outcome: 'right', note: 'x'.repeat(280) },
        { horizon: 20, direction: 'down', second_opinion: 'down', outcome: 'wrong', note: null },
        { horizon: 60, direction: 'up', second_opinion: null, outcome: 'unchanged', note: null },
      ];
      for (const changes of calls) expect(await save(changes)).toMatchObject(changes);
    });

    it('removes the calls of a deleted account, and no others', async () => {
      await db.exec(sql('my_page.sql'));
      await save();
      await save({ user_id: other });
      await db.query('delete from auth.users where id = $1', [user]);
      expect(await rows('select user_id from user_predictions')).toEqual([{ user_id: other }]);
    });

    it('is closed to the public keys and open to the backend', async () => {
      await db.exec(sql('my_page.sql'));
      expect(await rows(`select grantee::text, privilege_type::text as privilege from information_schema.role_table_grants
        where table_name = 'user_predictions' and grantee in ('anon', 'authenticated', 'service_role') order by 1, 2`))
        .toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE'].map((privilege) => ({ grantee: 'service_role', privilege })));
      expect(await rows(`select relrowsecurity as secured from pg_class where oid = 'user_predictions'::regclass`)).toEqual([{ secured: true }]);

      await db.exec('set role service_role');
      const { id } = await save();
      await db.query('update user_predictions set withdrawn_at = now()');
      expect(await rows('select id from user_predictions where withdrawn_at is not null')).toEqual([{ id }]);
      await db.query('delete from user_predictions where id = $1', [id]);
      expect(await rows('select id from user_predictions')).toEqual([]);
    });
  });

  describe('broker_accounts.sql', () => {
    const user = '0a1b2c3d-0000-4000-8000-000000000001';
    const TABLES = ['broker_connections', 'broker_oauth_clients', 'broker_oauth_states', 'broker_orders'];
    // The table as an earlier version made it.
    const [connections] = sql('features.sql').match(/create table if not exists public\.broker_connections[\s\S]*?enable row level security;/);
    const order = (change = {}) => {
      const row = {
        user_id: user, broker: 'alpaca', account_id: 'a1', is_paper: true, symbol: 'BRK-B', instrument: '{"symbol":"BRK-B"}', side: 'buy',
        quantity: 2, order_type: 'limit', limit_price: 500.25, price: 501, value: 1000.5, status: 'previewed', ...change,
      };
      const columns = Object.keys(row);
      return db.query(`insert into broker_orders (${columns}) values (${columns.map((_, i) => `$${i + 1}`)})`, Object.values(row));
    };
    beforeEach(async () => {
      // A Supabase database gives the public roles every new table.
      await db.exec(`create schema auth; create table auth.users (id uuid primary key); insert into auth.users values ('${user}');
        create role anon; create role authenticated; create role service_role;
        alter default privileges in schema public grant all on tables to anon, authenticated;
        ${connections}
        insert into broker_connections (user_id, key_id, secret_key) values ('${user}', 'plain-id', 'plain-value')`);
    });

    it('runs twice and leaves a connection of the earlier version as it is', async () => {
      const [before] = await rows('select * from broker_connections');
      await db.exec(sql('broker_accounts.sql'));
      await db.exec(sql('broker_accounts.sql'));
      expect(await rows('select * from broker_connections'))
        .toEqual([{
          ...before, credentials: null, label: null, needs_sign_in: false, updated_at: null, token_version: 0, refresh_lease_until: null, sign_in_ends_at: null,
        }]);
    });

    it('takes a sealed connection without the two plain columns', async () => {
      await db.exec(sql('broker_accounts.sql'));
      await db.exec(`insert into broker_connections (user_id, broker, credentials, label) values ('${user}', 'snaptrade', 'v1.a.b.c', 'Mine')`);
      expect(await rows(`select key_id, secret_key, credentials, label, needs_sign_in from broker_connections where broker = 'snaptrade'`))
        .toEqual([{ key_id: null, secret_key: null, credentials: 'v1.a.b.c', label: 'Mine', needs_sign_in: false }]);
    });

    it('lets a new connection take the place of the old one, with an id of its own', async () => {
      await db.exec(sql('broker_accounts.sql'));
      const id = '0a1b2c3d-0000-4000-8000-00000000000a';
      // What PostgREST makes of the upsert in brokers/connections.js.
      await db.exec(`insert into broker_connections (id, user_id, broker, credentials, key_id, secret_key) values ('${id}', '${user}', 'alpaca', 'v1.a.b.c', null, null)
        on conflict (user_id, broker) do update set id = excluded.id, credentials = excluded.credentials, key_id = excluded.key_id, secret_key = excluded.secret_key`);
      expect(await rows('select id, credentials, key_id, secret_key from broker_connections'))
        .toEqual([{ id, credentials: 'v1.a.b.c', key_id: null, secret_key: null }]);
    });

    it('refuses a connection without credentials, also after a second run', async () => {
      for (let run = 1; run <= 2; run += 1) {
        await db.exec(sql('broker_accounts.sql'));
        for (const columns of [{}, { key_id: 'plain-id' }, { secret_key: 'plain-value' }]) {
          const names = ['user_id', 'broker', ...Object.keys(columns)];
          const values = [user, `broker-${run}`, ...Object.values(columns)].map((value) => `'${value}'`);
          await expect(db.exec(`insert into broker_connections (${names}) values (${values})`), JSON.stringify(columns)).rejects.toThrow('violates check constraint');
        }
        await expect(db.exec('update broker_connections set key_id = null, secret_key = null')).rejects.toThrow('violates check constraint');
      }
      await db.exec(`update broker_connections set credentials = 'v1.a.b.c', key_id = null, secret_key = null`);
      await db.exec(sql('broker_accounts.sql'));
      expect(await rows('select credentials, key_id, secret_key from broker_connections')).toEqual([{ credentials: 'v1.a.b.c', key_id: null, secret_key: null }]);
    });

    it('runs twice beside an old row without credentials, and still refuses a new one', async () => {
      await db.exec(`alter table broker_connections alter column key_id drop not null;
        insert into broker_connections (user_id, broker, key_id, secret_key) values ('${user}', 'old', null, 'plain-value')`);
      for (let run = 1; run <= 2; run += 1) {
        await db.exec(sql('broker_accounts.sql'));
        await expect(db.exec(`insert into broker_connections (user_id, broker) values ('${user}', 'new')`)).rejects.toThrow('violates check constraint');
      }
      expect(await rows('select broker, key_id, credentials from broker_connections order by broker')).toEqual([
        { broker: 'alpaca', key_id: 'plain-id', credentials: null }, { broker: 'old', key_id: null, credentials: null },
      ]);
    });

    it('refuses an order that is not complete or not one the site makes', async () => {
      await db.exec(sql('broker_accounts.sql'));
      for (const change of [
        { side: 'short' }, { side: null }, { status: 'done' }, { status: null }, { order_type: 'stop' }, { order_type: null },
        { quantity: 0 }, { quantity: -1 }, { quantity: null }, { limit_price: null },
      ]) await expect(order(change), JSON.stringify(change)).rejects.toThrow(/violates (check|not-null) constraint/);
    });

    it('takes every status that an order can have', async () => {
      const statuses = ['drafted', 'previewed', 'question', 'refused', 'sending', 'sent', 'unknown', 'waiting'];
      await db.exec(sql('broker_accounts.sql'));
      for (const status of statuses) await order({ status });
      expect((await rows('select status from broker_orders order by status')).map((row) => row.status)).toEqual(statuses);
    });

    // Two requests that find the same tokens too old: what PostgREST makes of the lease in brokers/connections.js.
    it('gives the lease on the tokens of a connection to one request, until it ends', async () => {
      await db.exec(sql('broker_accounts.sql'));
      const take = async (now, until) => (await rows(`update broker_connections set refresh_lease_until = '${until}'
        where token_version = 0 and (refresh_lease_until is null or refresh_lease_until < '${now}') returning token_version`)).length;
      expect(await take('2026-12-28T15:00:00Z', '2026-12-28T15:00:30Z')).toBe(1);
      expect(await take('2026-12-28T15:00:01Z', '2026-12-28T15:00:31Z')).toBe(0);
      expect(await take('2026-12-28T15:00:31Z', '2026-12-28T15:01:01Z')).toBe(1);
      await db.exec('update broker_connections set token_version = token_version + 1, refresh_lease_until = null');
      expect(await take('2026-12-28T15:01:00Z', '2026-12-28T15:01:30Z')).toBe(0);
    });

    it('keeps a limit order and a market order, and nothing of an account that is gone', async () => {
      await db.exec(sql('broker_accounts.sql'));
      await order();
      await order({ order_type: 'market', limit_price: null, side: 'sell' });
      await db.exec(`insert into broker_oauth_states values ('hash', '${user}', 'moomoo', 'v1.a.b.c', now())`);
      expect(await rows(`select side, order_type, limit_price::float, id is not null and created_at is not null as filled from broker_orders order by side`))
        .toEqual([
          { side: 'buy', order_type: 'limit', limit_price: 500.25, filled: true },
          { side: 'sell', order_type: 'market', limit_price: null, filled: true },
        ]);
      await db.exec('delete from auth.users');
      expect(await rows(`select (select count(*) from broker_connections)::int as connections, (select count(*) from broker_oauth_states)::int as states,
        (select count(*) from broker_orders)::int as orders`)).toEqual([{ connections: 0, states: 0, orders: 0 }]);
    });

    it('closes all four tables to the public keys', async () => {
      const rights = () => rows(`select grantee::text, table_name::text as name, count(*)::int as rights from information_schema.role_table_grants
        where table_schema = 'public' and grantee in ('anon', 'authenticated', 'service_role') group by 1, 2 order by 1, 2`);
      expect((await rights()).map((row) => row.grantee)).toEqual(['anon', 'authenticated']);
      await db.exec(sql('broker_accounts.sql'));
      expect(await rights()).toEqual(TABLES.map((name) => ({ grantee: 'service_role', name, rights: 4 })));
      expect(await rows('select relname::text as name from pg_class where relrowsecurity order by 1')).toEqual(TABLES.map((name) => ({ name })));
    });
  });

  describe('practice_accounts.sql', () => {
    const OWNER = '00000000-0000-0000-0000-000000000001';
    beforeEach(() => db.exec(`create role anon; create role authenticated; create role service_role;
      create schema auth; create table auth.users (id uuid primary key); insert into auth.users values ('${OWNER}')`));

    it('can be run twice and keeps the account', async () => {
      await db.exec(sql('practice_accounts.sql'));
      await db.exec(`insert into practice_accounts (user_id, state) values ('${OWNER}', '{"since": "2026-12-31"}')`);
      await db.exec(sql('practice_accounts.sql'));
      expect(await rows('select state, version from practice_accounts')).toEqual([{ state: { since: '2026-12-31' }, version: 0 }]);
      await expect(db.exec(`insert into practice_accounts (user_id, state) values ('${OWNER}', '{}')`)).rejects.toThrow('duplicate key');
    });

    it('is closed to the public keys and open to the backend', async () => {
      await db.exec(sql('practice_accounts.sql'));
      expect(await rows(`select relrowsecurity from pg_class where relname = 'practice_accounts'`)).toEqual([{ relrowsecurity: true }]);
      for (const role of ['anon', 'authenticated']) {
        expect(await rows(`select has_table_privilege('${role}', 'practice_accounts', 'select, insert, update, delete') as may`)).toEqual([{ may: false }]);
      }
      expect(await rows(`select has_table_privilege('service_role', 'practice_accounts', 'select') as may`)).toEqual([{ may: true }]);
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
