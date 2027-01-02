import { readFileSync } from 'node:fs';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../index.js';
import { loadModelHistory } from '../utils/computeSignals.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

vi.mock('../utils/computeSignals.js', async (original) => ({ ...await original(), loadModelHistory: vi.fn() }));

const OWNER = 'the-owner';
let user;
let tables;
let failure; // what every query on practice_accounts gives as its error
let prices; // ticker: its bars, or the error that loading them gives

/** Answers like the database, and refuses a query on an account that names no user unless it is the scheduled run. */
function table(name) {
  let action = 'select';
  let values;
  let single = false;
  const where = [];
  const run = () => {
    if (name === 'practice_accounts' && failure) return { data: null, error: failure };
    const found = tables[name].filter((row) => where.every(([column, value]) => row[column] === value));
    if (action === 'insert') {
      if (tables[name].some((row) => row.user_id === values.user_id)) return { data: null, error: { code: '23505', message: 'duplicate key' } };
      const row = { started_at: '2027-01-02T18:00:00+00:00', version: 0, ...structuredClone(values) };
      tables[name].push(row);
      return { data: single ? row : [row], error: null };
    }
    if (action !== 'select') expect(where.map(([column]) => column)).toContain('user_id');
    if (action === 'update') found.forEach((row) => Object.assign(row, structuredClone(values)));
    if (action === 'delete') tables[name] = tables[name].filter((row) => !found.includes(row));
    return { data: structuredClone(found), error: null };
  };
  const query = {
    select: () => query,
    insert: (row) => { action = 'insert'; values = row; return query; },
    update: (row) => { action = 'update'; values = row; return query; },
    delete: () => { action = 'delete'; return query; },
    eq: (column, value) => { where.push([column, value]); return query; },
    order: () => query,
    single: () => { single = true; return query; },
    then: (resolve, reject) => Promise.resolve().then(run).then(resolve, reject),
  };
  return query;
}

const bar = (date, close) => ({ date: `${date}T21:00:00.000Z`, close, datePrecision: 'timestamp', exchangeTimezone: 'America/New_York' });
/** A close on a day near the end of each month of 2026, rising or falling by 1 a month from 20. */
const year = (step) => Array.from({ length: 12 }, (_, i) => bar(i === 11 ? '2026-12-31' : `2026-${String(i + 1).padStart(2, '0')}-27`, 20 + step * i));

beforeEach(() => {
  // Saturday noon in New York, after the last close of 2026.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-02T17:00:00Z') });
  vi.stubEnv('BROKER_OWNER_IDS', OWNER);
  vi.stubEnv('CRON_SECRET', 'made-up-secret');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  user = OWNER;
  failure = null;
  tables = { practice_accounts: [], watchlists: [] };
  prices = { UPP: year(1), DWN: year(-1) };
  vi.spyOn(supabaseAdmin.auth, 'getUser').mockImplementation(async () => ({ data: { user: { id: user } }, error: null }));
  vi.spyOn(supabaseAdmin, 'from').mockImplementation(table);
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network in tests'));
  loadModelHistory.mockImplementation(async (symbol) => {
    if (Array.isArray(prices[symbol])) return { history: prices[symbol] };
    throw prices[symbol] ?? Object.assign(new Error('not found'), { code: 'SYMBOL_NOT_FOUND' });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const signedIn = (test) => test.set('Authorization', 'Bearer made-up');
const get = () => signedIn(request(app).get('/api/practice'));
const start = () => signedIn(request(app).post('/api/practice'));
const stop = () => signedIn(request(app).delete('/api/practice'));
const runJob = () => request(app).get('/api/practice/run').set('Authorization', 'Bearer made-up-secret');
const follow = (...symbols) => { tables.watchlists = symbols.map((symbol, id) => ({ id, user_id: OWNER, symbol })); };
const closeMonday = (up, down) => {
  vi.setSystemTime(new Date('2027-01-04T23:10:00Z'));
  prices.UPP = [...prices.UPP, bar('2027-01-04', up)];
  prices.DWN = [...prices.DWN, bar('2027-01-04', down)];
};

describe('starting a practice account', () => {
  it('splits 500 dollars over the watchlist, and trades nothing yet', async () => {
    follow('UPP', 'DWN', 'GONE');
    const { status, body } = await start();
    expect(status).toBe(201);
    expect(body.account).toMatchObject({ since: '2026-12-31', nextCheck: '2027-01-04', skipped: ['GONE'], trades: [], values: [] });
    expect(body.account.pots.UPP).toMatchObject({ value: 250, hold: 250, invested: false, above: true });
    expect(body.account.pots.DWN).toMatchObject({ value: 250, above: false });
    expect((await get()).body).toEqual({ available: true, account: body.account });
  });

  it('refuses a second one, and keeps the first', async () => {
    follow('UPP');
    await start();
    const saved = structuredClone(tables.practice_accounts);
    follow('DWN');
    const { status, body } = await start();
    expect([status, body.error]).toEqual([409, 'Your practice account is running already.']);
    expect(tables.practice_accounts).toEqual(saved);
  });

  it('starts nothing while a price cannot be loaded, because that stock would be left out for good', async () => {
    follow('UPP', 'DWN');
    prices.DWN = new Error('Too many requests');
    const { status, body } = await start();
    expect(status).toBe(503);
    expect(body.error).toContain('The prices of DWN could not be loaded');
    expect(tables.practice_accounts).toEqual([]);
  });

  it('needs a stock with prices', async () => {
    expect((await start()).body.error).toContain('Your watchlist is empty');
    follow('GONE');
    expect((await start()).body.error).toBe('None of the stocks on your watchlist has prices.');
  });

  it('leaves out the price of a session that is still open', async () => {
    vi.setSystemTime(new Date('2027-01-04T18:00:00Z'));
    follow('UPP');
    prices.UPP = [...prices.UPP, bar('2027-01-04', 1)];
    expect((await start()).body.account).toMatchObject({ since: '2026-12-31', nextCheck: '2027-01-04' });
  });
});

describe('the scheduled run', () => {
  it('buys by itself after the next close, once', async () => {
    follow('UPP', 'DWN');
    await start();
    expect((await runJob()).body).toEqual({ accounts: 1, updated: 0 }); // no close since the start

    closeMonday(33, 5);
    expect((await runJob()).body).toEqual({ accounts: 1, updated: 1 });
    const { account } = (await get()).body;
    expect(account.trades).toEqual([{ day: '2027-01-04', symbol: 'UPP', side: 'buy', price: 33, amount: 250, close: 31, average: 26.5 }]);
    expect(account.values).toEqual([{ day: '2027-01-04', strategy: 499.75, hold: 499.5 }]);
    expect(account.nextCheck).toBe('2027-02-01');

    expect((await runJob()).body).toEqual({ accounts: 1, updated: 0 });
    expect((await get()).body.account).toEqual(account);
  });

  it('does not bring back an account that was stopped while it ran', async () => {
    follow('UPP', 'DWN');
    await start();
    closeMonday(33, 5);
    const load = loadModelHistory.getMockImplementation();
    loadModelHistory.mockImplementation(async (symbol) => { tables.practice_accounts = []; return load(symbol); });
    expect((await runJob()).body).toEqual({ accounts: 1, updated: 0 });
    expect(tables.practice_accounts).toEqual([]);
  });

  it('does not count twice when two runs overlap', async () => {
    follow('UPP', 'DWN');
    await start();
    closeMonday(33, 5);
    const runs = await Promise.all([runJob(), runJob()]);
    expect(runs.map(({ body }) => body.updated).sort()).toEqual([0, 1]);
    expect(tables.practice_accounts[0]).toMatchObject({ version: 1 });
    expect(tables.practice_accounts[0].state.trades).toHaveLength(1);
  });

  it('needs the secret of the scheduler', async () => {
    expect((await request(app).get('/api/practice/run')).status).toBe(401);
    expect((await signedIn(request(app).get('/api/practice/run'))).status).toBe(401);
    vi.stubEnv('CRON_SECRET', '');
    expect((await request(app).get('/api/practice/run').set('Authorization', 'Bearer ')).status).toBe(401);
  });
});

describe('who may use it', () => {
  it('needs sign-in', async () => {
    for (const method of ['get', 'post', 'delete']) expect((await request(app)[method]('/api/practice')).status).toBe(401);
  });

  it('is for the owner only', async () => {
    follow('UPP');
    await start();
    user = 'somebody';
    expect((await get()).body).toEqual({ available: false, account: null });
    expect((await start()).status).toBe(403);
    expect((await stop()).status).toBe(204);
    expect(tables.practice_accounts).toHaveLength(1);
  });

  it('can be stopped, and started again with the watchlist of then', async () => {
    follow('UPP');
    await start();
    expect((await stop()).status).toBe(204);
    expect((await get()).body).toEqual({ available: true, account: null });
    follow('DWN');
    expect(Object.keys((await start()).body.account.pots)).toEqual(['DWN']);
  });

  it('says so when the table is not there yet', async () => {
    failure = { code: 'PGRST205', message: 'Could not find the table' };
    follow('UPP');
    for (const answer of [await get(), await start()]) {
      expect([answer.status, answer.body.code]).toEqual([503, 'NOT_SET_UP']);
    }
  });
});

it('has no way to a broker: pretend money only', () => {
  for (const file of ['routes/practice.js', 'utils/practice.js']) {
    const code = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    expect(code).not.toMatch(/from '[^']*broker|broker_|fetch\(|LIVE_ORDERS/);
  }
});
