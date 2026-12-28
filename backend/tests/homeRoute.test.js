import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

let user; // another one for every test, because requests are limited by account
let userCount = 0;
let tables;
let failures; // 'select alert_events': the error it gives, or a promise that the answer waits for
let selected; // the columns asked for, by table
let asked; // the tickers asked for, by table

const ACCOUNT_TABLES = ['user_preferences', 'alert_events', 'watchlists'];
const NO_COLUMN = { code: '42703', message: 'column user_preferences.last_seen_at does not exist' };

/** One column of an answer: `name`, or `alias:name->3` for an element of a JSON list. */
function pick(row, column) {
  const [, alias, name, index] = column.match(/^(?:(\w+):)?(\w+)(?:->(\d+))?$/);
  return [alias ?? name, index ? row[name][index] ?? null : row[name]];
}

/** Answers like the database. The service key sees every account, so a query on a table of accounts has to name the user. */
function table(name) {
  let found = [...tables[name]];
  let action = 'select';
  let columns;
  let values;
  let owner = null;
  const where = (test) => { found = found.filter(test); return query; };
  const run = async () => {
    if (ACCOUNT_TABLES.includes(name) && (action === 'upsert' ? values.user_id : owner) !== user) throw new Error(`${action} ${name} for any user`);
    const error = await failures[`${action} ${name}`];
    if (error) return { data: null, error };
    if (action === 'upsert') {
      const row = tables[name].find((other) => other.user_id === user);
      if (row) Object.assign(row, values);
      else tables[name].push({ last_seen_at: null, previous_seen_at: null, ...values });
      return { data: null, error: null };
    }
    return { data: found.map((row) => Object.fromEntries(columns.map((column) => pick(row, column)))), error: null };
  };
  const query = {
    select: (list) => { selected[name] = list; columns = list.split(', '); return query; },
    upsert: (row, options) => {
      expect(options).toEqual({ onConflict: 'user_id' });
      action = 'upsert';
      values = row;
      return query;
    },
    eq: (column, value) => {
      if (column === 'user_id') owner = value;
      return where((row) => row[column] === value);
    },
    in: (column, list) => { asked[name] = list; return where((row) => list.includes(row[column])); },
    gt: (column, value) => where((row) => Date.parse(row[column]) > Date.parse(value)),
    gte: (column, value) => where((row) => row[column] >= value),
    order: (column, { ascending = true } = {}) => {
      // The id only orders rows of the same moment, which these tables do not have.
      if (column !== 'id') found.sort((a, b) => (ascending ? 1 : -1) * a[column].localeCompare(b[column]));
      return query;
    },
    limit: (count) => { found = found.slice(0, count); return query; },
    abortSignal: () => query,
    then: (resolve, reject) => Promise.resolve().then(run).then(resolve, reject),
  };
  return query;
}

beforeEach(() => {
  // Tuesday noon in New York.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T17:00:00Z') });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  userCount += 1;
  user = `user-${userCount}`;
  tables = { user_preferences: [], alert_events: [], watchlists: [], model_forecasts: [], news_sentiment: [] };
  failures = {};
  selected = {};
  asked = {};
  vi.spyOn(supabaseAdmin.auth, 'getUser').mockImplementation(async () => ({ data: { user: { id: user } }, error: null }));
  vi.spyOn(supabaseAdmin, 'from').mockImplementation(table);
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network in tests'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const signedIn = (test) => test.set('Authorization', 'Bearer made-up');
const load = async () => {
  const { status, body } = await signedIn(request(app).get('/api/home'));
  expect(status).toBe(200);
  return body;
};
const seen = () => signedIn(request(app).post('/api/home/seen'));
/** The reader's watchlist, newest first. */
const follow = (...symbols) => {
  tables.watchlists = [
    ...symbols.map((symbol, i) => ({ id: `row-${i}`, user_id: user, symbol, inserted_at: new Date(Date.UTC(2026, 11, 1) - i * 60_000).toISOString() })),
    { id: 'other', user_id: 'somebody', symbol: 'KO', inserted_at: '2026-12-02T00:00:00+00:00' },
  ];
};
const visited = (lastSeen, previousSeen = null) => {
  tables.user_preferences = [
    { user_id: 'somebody', last_seen_at: '2026-01-01T00:00:00+00:00', previous_seen_at: '2026-01-01T00:00:00+00:00' },
    { user_id: user, last_symbol: 'MSFT', last_seen_at: lastSeen, previous_seen_at: previousSeen },
  ];
};
const visit = () => {
  const { last_seen_at: last, previous_seen_at: previous } = tables.user_preferences.find((row) => row.user_id === user);
  return { last, previous };
};
const alert = (id, triggeredAt, changes) => ({ id, user_id: user, symbol: 'AAPL', message: `Alert ${id}`, triggered_at: triggeredAt, ...changes });

const points = (base) => Array.from({ length: 60 }, (_, i) => ({ date: `day ${i + 1}`, value: base + i, lower: base + i - 5, upper: base + i + 5 }));
const at = (base) => ({ 5: points(base)[4], 20: points(base)[19], 60: points(base)[59] });
const forecast = (symbol, asOf, base = 100, changes = {}) => ({ symbol, as_of: asOf, model: 'timesfm-2.5', last_close: base, points: points(base), ...changes });
const news = (symbol, asOf, sentiment = 0.25, count = 8) => ({ symbol, as_of: asOf, sentiment, article_count: count });

describe('/api/home', () => {
  it('needs a signed-in user', async () => {
    const api = request(app);
    const answers = await Promise.all([api.get('/api/home'), api.get('/api/home/stocks'), api.post('/api/home/seen')]);
    expect(answers.map((response) => response.status)).toEqual([401, 401, 401]);
    expect(supabaseAdmin.from).not.toHaveBeenCalled();
  });

  it('is empty, with nothing missing, for a new account', async () => {
    expect(await load()).toEqual({ since: null, alerts: [], saved: {}, missing: [] });
  });
});

describe('GET /api/home: since the last visit', () => {
  const PREVIOUS = '2026-12-28T09:00:00+00:00';

  it('starts at the end of the visit before this one while a visit goes on, for 30 minutes', async () => {
    visited('2026-12-29T16:31:00+00:00', PREVIOUS); // 29 minutes ago
    expect((await load()).since).toBe(PREVIOUS);
    visited('2026-12-29T16:29:00+00:00', PREVIOUS); // 31 minutes ago
    expect((await load()).since).toBe('2026-12-29T16:29:00+00:00');
  });

  it('has the reader\'s own alerts from then on, the newest first', async () => {
    visited('2026-12-29T16:31:00+00:00', PREVIOUS);
    tables.alert_events = [
      alert('before', '2026-12-28T08:59:59+00:00'),
      alert('first', '2026-12-28T09:00:01+00:00', { symbol: 'BRK.B', rule_type: 'price_above', seen: false }),
      alert('second', '2026-12-29T16:45:00+00:00'),
      alert('somebody else\'s', '2026-12-29T16:46:00+00:00', { user_id: 'somebody' }),
    ];
    expect((await load()).alerts).toEqual([
      { id: 'second', symbol: 'AAPL', message: 'Alert second', triggeredAt: '2026-12-29T16:45:00+00:00' },
      // An alert saved before tickers were normalised.
      { id: 'first', symbol: 'BRK-B', message: 'Alert first', triggeredAt: '2026-12-28T09:00:01+00:00' },
    ]);
  });

  it('has the alerts of the last seven days on a first visit', async () => {
    tables.alert_events = [alert('old', '2026-12-22T16:59:00+00:00'), alert('new', '2026-12-22T17:01:00+00:00')];
    const { since, alerts } = await load();
    expect([since, alerts.map(({ id }) => id)]).toEqual([null, ['new']]);
  });

  it('has the newest 20 alerts at most', async () => {
    tables.alert_events = Array.from({ length: 25 }, (_, i) => alert(i, `2026-12-29T10:${10 + i}:00+00:00`));
    expect((await load()).alerts.map(({ id }) => id)).toEqual(Array.from({ length: 20 }, (_, i) => 24 - i));
  });
});

describe('GET /api/home: what the daily job saved', () => {
  it('is asked for the reader\'s own stocks only, and for three points of the sixty', async () => {
    follow('AAPL', 'BRK.B', 'BRK-B', 'MSFT');
    tables.model_forecasts = [
      forecast('AAPL', '2026-12-24', 200), forecast('AAPL', '2026-12-28', 210), forecast('AAPL', '2026-12-23', 190),
      forecast('AAPL', '2026-12-29', 999, { model: 'another' }), forecast('BRK-B', '2026-12-28', 500), forecast('KO', '2026-12-28', 70),
    ];
    tables.news_sentiment = [news('AAPL', '2026-12-28', -0.5, 12), news('AAPL', '2026-12-24', 0.9), news('BRK-B', '2026-12-28', null, 2), news('KO', '2026-12-28')];
    const { saved, missing } = await load();
    expect(saved).toEqual({
      AAPL: {
        secondOpinion: { asOf: '2026-12-28', lastClose: 210, points: at(210) },
        news: { sentiment: -0.5, articleCount: 12, asOf: '2026-12-28' },
      },
      // Fewer than three headlines give no score.
      'BRK-B': { secondOpinion: { asOf: '2026-12-28', lastClose: 500, points: at(500) }, news: { sentiment: null, articleCount: 2, asOf: '2026-12-28' } },
      MSFT: { secondOpinion: null, news: null },
    });
    expect(missing).toEqual([]);
    expect(asked).toEqual({ model_forecasts: ['AAPL', 'BRK-B', 'MSFT'], news_sentiment: ['AAPL', 'BRK-B', 'MSFT'] });
    expect(selected.model_forecasts).toBe('symbol, as_of, last_close, p5:points->4, p20:points->19, p60:points->59');
  });

  it('is left out when it is more than five trading days old', async () => {
    follow('AAPL');
    tables.model_forecasts = [forecast('AAPL', '2026-12-24')];
    tables.news_sentiment = [news('AAPL', '2026-12-24')];
    // The fifth session after Thursday the 24th is Monday 4 January: eleven days on, over two weekends and two holidays.
    vi.setSystemTime(new Date('2027-01-04T22:00:00Z'));
    expect((await load()).saved.AAPL).toMatchObject({ secondOpinion: { asOf: '2026-12-24' }, news: { asOf: '2026-12-24' } });
    vi.setSystemTime(new Date('2027-01-05T17:00:00Z'));
    expect(await load()).toMatchObject({ saved: { AAPL: { secondOpinion: null, news: null } }, missing: [] });
  });
});

describe('GET /api/home when a table cannot be read', () => {
  beforeEach(() => {
    follow('AAPL');
    visited('2026-12-29T16:29:00+00:00');
    tables.alert_events = [alert('early', '2026-12-29T16:00:00+00:00'), alert('late', '2026-12-29T16:45:00+00:00')];
    tables.model_forecasts = [forecast('AAPL', '2026-12-28')];
    tables.news_sentiment = [news('AAPL', '2026-12-28')];
  });
  const WHOLE = {
    since: '2026-12-29T16:29:00+00:00',
    alerts: [{ id: 'late', symbol: 'AAPL', message: 'Alert late', triggeredAt: '2026-12-29T16:45:00+00:00' }],
    saved: { AAPL: { secondOpinion: { asOf: '2026-12-28', lastClose: 100, points: at(100) }, news: { sentiment: 0.25, articleCount: 8, asOf: '2026-12-28' } } },
    missing: [],
  };
  const EARLY = { id: 'early', symbol: 'AAPL', message: 'Alert early', triggeredAt: '2026-12-29T16:00:00+00:00' };

  it.each([
    // Without the last visit it falls back on seven days.
    ['user_preferences', 'visit', { since: null, alerts: [...WHOLE.alerts, EARLY] }],
    ['alert_events', 'alerts', { alerts: [] }],
    ['watchlists', 'watchlist', { saved: {} }],
    ['model_forecasts', 'secondOpinion', { saved: { AAPL: { ...WHOLE.saved.AAPL, secondOpinion: null } } }],
    ['news_sentiment', 'news', { saved: { AAPL: { ...WHOLE.saved.AAPL, news: null } } }],
  ])('leaves out what is in %s, names it and keeps the rest', async (name, part, changes) => {
    expect(await load()).toEqual(WHOLE);
    failures[`select ${name}`] = { code: '42P01', message: 'relation missing at secret-host' };
    const body = await load();
    expect(body).toEqual({ ...WHOLE, ...changes, missing: [part] });
    expect(JSON.stringify(body)).not.toContain('secret-host');
  });

  it('gives up on a watchlist that does not answer within five seconds, and has the rest', async () => {
    const now = new Date('2026-12-29T17:00:00Z');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now });
    const reached = Promise.withResolvers();
    Object.defineProperty(failures, 'select watchlists', { get: () => { reached.resolve(); return new Promise(() => {}); } });
    let answered = false;
    const response = load().finally(() => { answered = true; });
    await reached.promise;
    await vi.advanceTimersByTimeAsync(4_999);
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await response).toEqual({ ...WHOLE, saved: {}, missing: ['watchlist'] });
  });

  it('answers when nothing can be read', async () => {
    for (const name of Object.keys(tables)) failures[`select ${name}`] = { message: 'timed out' };
    const { missing, ...rest } = await load();
    expect(rest).toEqual({ since: null, alerts: [], saved: {} });
    expect(missing).toEqual(expect.arrayContaining(['visit', 'alerts', 'watchlist']));
  });

  it('names the visit before backend/sql/my_page.sql has been run', async () => {
    failures['select user_preferences'] = NO_COLUMN;
    expect(await load()).toMatchObject({ since: null, saved: WHOLE.saved, missing: ['visit'] });
  });
});

describe('POST /api/home/seen', () => {
  const open = async (time) => {
    vi.setSystemTime(new Date(time));
    const { since } = await load();
    const response = await seen();
    expect([response.status, response.text]).toEqual([204, '']);
    return since;
  };

  it('starts the first visit', async () => {
    expect(await open('2026-12-28T08:00:00Z')).toBeNull();
    expect(tables.user_preferences).toEqual([{ user_id: user, last_seen_at: '2026-12-28T08:00:00.000Z', previous_seen_at: null }]);
    // Within the first visit there is still none before it.
    expect(await open('2026-12-28T08:10:00Z')).toBeNull();
  });

  it('does not move the end of the last visit when it is sent twice within a visit', async () => {
    visited('2026-12-28T08:00:00+00:00', '2026-12-27T08:00:00+00:00');
    await open('2026-12-29T09:00:00Z');
    expect(visit()).toEqual({ last: '2026-12-29T09:00:00.000Z', previous: '2026-12-28T08:00:00+00:00' });
    await open('2026-12-29T09:29:00Z');
    expect(visit()).toEqual({ last: '2026-12-29T09:29:00.000Z', previous: '2026-12-28T08:00:00+00:00' });
    // 58 minutes after the visit began, and 29 after its last page.
    expect(await open('2026-12-29T09:58:00Z')).toBe('2026-12-28T08:00:00+00:00');
    // 31 minutes later is another visit.
    expect(await open('2026-12-29T10:29:00Z')).toBe('2026-12-29T09:58:00.000Z');
    expect(visit().previous).toBe('2026-12-29T09:58:00.000Z');
  });

  it('keeps the start for a page left open overnight, refreshed in the morning, and for a second tab', async () => {
    visited('2026-12-27T20:00:00+00:00');
    await open('2026-12-28T22:00:00Z'); // left open
    const evening = '2026-12-28T22:00:00.000Z';
    expect(await open('2026-12-29T08:00:00Z')).toBe(evening);
    expect(await open('2026-12-29T08:00:20Z')).toBe(evening); // refreshed again
    // Two tabs opened at the same moment both read before either is saved.
    vi.setSystemTime(new Date('2026-12-29T08:05:00Z'));
    expect(await Promise.all([load(), load()])).toMatchObject([{ since: evening }, { since: evening }]);
    await Promise.all([seen(), seen()]);
    expect(await open('2026-12-29T08:06:00Z')).toBe(evening);
  });

  it('leaves the reader\'s settings and other accounts as they are', async () => {
    visited('2026-12-28T08:00:00+00:00');
    const [other] = structuredClone(tables.user_preferences);
    await seen();
    expect(tables.user_preferences).toEqual([other, {
      user_id: user, last_symbol: 'MSFT', last_seen_at: '2026-12-29T17:00:00.000Z', previous_seen_at: '2026-12-28T08:00:00+00:00',
    }]);
  });

  it.each([
    ['select', NO_COLUMN],
    ['select', { code: 'PGRST205', message: 'Could not find the table' }],
    ['upsert', { code: 'PGRST204', message: 'Could not find the column' }],
  ])('says that visits are not set up before backend/sql/my_page.sql has been run (%s, %j)', async (action, error) => {
    failures[`${action} user_preferences`] = error;
    const response = await seen();
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: 'Visits are not set up on this site yet, so this one was not saved.', code: 'NOT_SET_UP' });
    expect(console.warn.mock.calls).toEqual([[`POST /api/home/seen is not set up (${error.code}):`, error.message]]);
  });

  it('names no table when the database fails, and saves no guess about the last visit', async () => {
    visited('2026-12-28T08:00:00+00:00');
    failures['select user_preferences'] = { code: '57014', message: 'canceling statement at secret-host' };
    const response = await seen();
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Something went wrong on the server. Please try again.' });
    expect(visit()).toEqual({ last: '2026-12-28T08:00:00+00:00', previous: null });
  });
});

describe('GET /api/home/stocks', () => {
  const chart = (closes) => Response.json({ chart: { result: [{
    timestamp: closes.map((_, i) => Date.parse('2026-12-28T14:30:00Z') / 1000 + i * 86_400),
    meta: { currency: 'USD', exchangeTimezoneName: 'America/New_York' }, indicators: { quote: [{ close: closes }] },
  }] } });
  const stocks = () => signedIn(request(app).get('/api/home/stocks'));
  let priced;
  beforeEach(() => {
    vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
    vi.stubEnv('TWELVE_DATA_API_KEY', '');
    priced = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
      const symbol = decodeURIComponent(new URL(target).pathname.split('/').at(-1));
      priced.push(symbol);
      if (symbol === 'HOMEGONE') return new Response('', { status: 404 });
      if (symbol === 'HOMEDOWN') return new Response('private upstream detail', { status: 500 });
      return chart([100, 102]);
    });
  });
  const row = (symbol, changes) => ({
    symbol, status: 'ok', price: 102, changePercent: 2, currency: 'USD', asOf: '2026-12-29T14:30:00.000Z', usualMovePercent: null, ranges: null, splits: [], ...changes,
  });
  const blank = { price: null, changePercent: null, currency: null, asOf: null, splits: null };

  it('has each of the reader\'s own stocks, and a bad one does not hold up the others', async () => {
    follow('HOMEGONE', 'HOMEDOWN', 'BF.B', 'HOMEA');
    const { status, body } = await stocks();
    expect(status).toBe(200);
    expect(body).toEqual({
      rows: [row('HOMEGONE', { ...blank, status: 'not_found' }), row('HOMEDOWN', { ...blank, status: 'unavailable' }), row('BF-B'), row('HOMEA')],
      omitted: 0,
      fetchedAt: '2026-12-29T17:00:00.000Z',
    });
    expect(priced).not.toContain('KO');
  });

  it('covers 60 stocks and says how many it leaves out', async () => {
    follow(...Array.from({ length: 63 }, (_, i) => `HOME${i}`));
    const { body } = await stocks();
    expect(body.rows.map(({ symbol }) => symbol)).toEqual(Array.from({ length: 60 }, (_, i) => `HOME${i}`));
    expect(body.omitted).toBe(3);
  });

  it('is an error, not an empty list, when the watchlist cannot be read', async () => {
    failures['select watchlists'] = { message: 'timed out at secret-host' };
    const response = await stocks();
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Something went wrong on the server. Please try again.' });
  });

  it('is an error when the watchlist does not answer within five seconds', async () => {
    const now = new Date('2026-12-29T17:00:00Z');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now });
    const reached = Promise.withResolvers();
    Object.defineProperty(failures, 'select watchlists', { get: () => { reached.resolve(); return new Promise(() => {}); } });
    let response;
    stocks().then((answer) => { response = answer; });
    await reached.promise;
    await vi.advanceTimersByTimeAsync(4_999);
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(response).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(response).toBeDefined());
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Something went wrong on the server. Please try again.' });
    expect(priced).toEqual([]);
  });

  it('takes 20 requests a minute from one account', async () => {
    for (let i = 0; i < 20; i += 1) expect((await stocks()).status).toBe(200);
    const refused = await stocks();
    expect(refused.status).toBe(429);
    expect(refused.body).toEqual({ error: 'You can load your stocks 20 times a minute. Try again in a minute.' });
  });
});
