import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

let user; // another one for every test, because requests are limited by account
let userCount = 0;
let tables;
let failures; // 'select user_predictions': the error it gives
let saves; // what was written to user_predictions, in order
let asked; // the tickers of the price requests
let periods; // and the range and interval of each
let answers; // ticker: what the provider answers, a chart by default
let isStuck; // the database takes every question and never answers
let limited; // the queries that are given up after a while, as 'select user_predictions'

// What is kept for five minutes is kept here for each test by itself, so that all of them can use AAPL.
vi.mock('../utils/requestCache.js', async (importOriginal) => {
  const { createRequestCache } = await importOriginal();
  return {
    createRequestCache: (options) => {
      const cached = createRequestCache(options);
      return (key, ...rest) => cached(`${user} ${key}`, ...rest);
    },
  };
});

const blankCall = {
  user_id: null, symbol: 'AAPL', direction: 'up', horizon: 5, price_date: '2026-12-10', start_price: 100, target_date: '2026-12-17',
  note: null, second_opinion: null, created_at: '2026-12-10T15:00:00+00:00', withdrawn_at: null, outcome: null, actual_price: null,
  actual_date: null, change_percent: null, graded_at: null,
};
// Thursday 10 December and five sessions on is Thursday the 17th, so these are due.
const call = (changes) => ({ ...blankCall, user_id: user, ...changes });
const OPEN = { price_date: '2026-12-24', target_date: '2027-01-04' };

let answerCap; // the most rows PostgREST gives in one answer, a setting of the project

/**
 * Answers like the database: filters, sorts, limits and saves, with the rule of one open call per stock and horizon.
 * The service key sees every account, so a query on a table of accounts has to name the user.
 */
function table(name) {
  let found = [...tables[name]];
  let action = 'select';
  let columns = '*';
  let values;
  let owner = null;
  let limit = null;
  let [from, to] = [0, Infinity];
  const orders = [];
  const where = (test) => { found = found.filter(test); return query; };
  const run = async () => {
    if (limit) limited.push(`${action} ${name}`);
    if (isStuck) {
      return new Promise((resolve) => {
        if (limit?.aborted) resolve({ data: null, error: { code: '', message: 'AbortError: This operation was aborted' } });
      });
    }
    if (name !== 'model_forecasts' && (action === 'insert' ? values.user_id : owner) !== user) throw new Error(`${action} ${name} for any user`);
    const error = failures[`${action} ${name}`];
    if (error) return { data: null, error };
    if (action === 'update') {
      found.forEach((row) => Object.assign(row, values));
      saves.push(...found.map(({ id }) => ({ id, ...values })));
    }
    if (action === 'insert') {
      const isOpen = (row) => !row.withdrawn_at && !row.graded_at;
      if (tables[name].some((row) => isOpen(row) && ['user_id', 'symbol', 'horizon'].every((key) => row[key] === values[key]))) {
        return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
      }
      saves.push(values);
      found = [{ ...blankCall, id: 'new-call', created_at: '2026-12-26T12:00:00+00:00', ...values }];
      tables[name].push(...found);
    }
    found.sort((a, b) => orders.reduce((order, compare) => order || compare(a, b), 0));
    const names = columns === '*' ? null : columns.split(', ');
    const rows = found.slice(from, Math.min(to, from + answerCap));
    return { data: structuredClone(names ? rows.map((row) => Object.fromEntries(names.map((column) => [column, row[column]]))) : rows), error: null };
  };
  const first = async () => {
    const { data, error } = await run();
    return { data: data?.[0] ?? null, error };
  };
  const query = {
    select: (list = '*') => { columns = list; return query; },
    insert: (row) => { action = 'insert'; values = row; return query; },
    update: (row) => { action = 'update'; values = row; return query; },
    eq: (column, value) => {
      if (column === 'user_id') owner = value;
      return where((row) => row[column] === value);
    },
    is: (column, value) => where((row) => row[column] === value),
    lte: (column, value) => where((row) => row[column] <= value),
    gte: (column, value) => where((row) => Date.parse(row[column]) >= Date.parse(value)),
    match: (filters) => where((row) => Object.entries(filters).every(([column, value]) => row[column] === value)),
    order: (column, { ascending = true } = {}) => {
      orders.push((a, b) => (ascending ? 1 : -1) * a[column].localeCompare(b[column]));
      return query;
    },
    limit: (count) => { to = count; return query; },
    range: (first, last) => { [from, to] = [first, last + 1]; return query; },
    abortSignal: (signal) => { limit = signal; return query; },
    single: first,
    maybeSingle: first,
    then: (resolve, reject) => Promise.resolve().then(run).then(resolve, reject),
  };
  return query;
}

/** Daily prices of 100 to `to`, except where `closes` says otherwise. */
function chart(closes = {}, { to = '2026-12-24', zone = 'America/New_York', opensUtc = 14.5, weekends = false, splits } = {}) {
  const days = [];
  for (let time = Date.parse('2026-10-01'); time <= Date.parse(to); time += 86_400_000) {
    if (weekends || ![0, 6].includes(new Date(time).getUTCDay())) days.push(time);
  }
  return Response.json({ chart: { result: [{
    timestamp: days.map((time) => time / 1000 + opensUtc * 3600),
    meta: { currency: 'USD', exchangeTimezoneName: zone },
    events: { splits },
    indicators: { quote: [{ close: days.map((time) => {
      const day = new Date(time).toISOString().slice(0, 10);
      return day in closes ? closes[day] : 100;
    }) }] },
  }] } });
}
/** What Yahoo lists for a 10 for 1 split at the opening of a day in New York. */
const tenForOne = (day) => ({ 1: { date: Date.parse(`${day}T14:30:00Z`) / 1000, numerator: 10, denominator: 1 } });
const DOWN = () => new Response('private upstream detail', { status: 500 });
const UNKNOWN = () => new Response('', { status: 404 });
/** Yahoo is down and Twelve Data answers, which does not say whether there was a split. */
const twelveDataOnly = async (target) => (new URL(target).hostname === 'api.twelvedata.com'
  ? Response.json({ meta: { exchange_timezone: 'America/New_York' }, values: ['2026-12-10', '2026-12-17', '2026-12-18'].map((datetime) => ({ datetime, close: '10' })) })
  : DOWN());

beforeEach(() => {
  // A Saturday. The last session was Thursday the 24th.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:00:00Z') });
  vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
  vi.stubEnv('TWELVE_DATA_API_KEY', '');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  userCount += 1;
  user = `user-${userCount}`;
  tables = { user_predictions: [], watchlists: [], model_forecasts: [] };
  failures = {};
  saves = [];
  asked = [];
  periods = [];
  answers = {};
  answerCap = 1000;
  isStuck = false;
  limited = [];
  vi.spyOn(supabaseAdmin.auth, 'getUser').mockImplementation(async () => ({ data: { user: { id: user } }, error: null }));
  vi.spyOn(supabaseAdmin, 'from').mockImplementation(table);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
    const { pathname, searchParams } = new URL(target);
    const symbol = decodeURIComponent(pathname.split('/').at(-1));
    asked.push(symbol);
    periods.push(`${searchParams.get('range')} ${searchParams.get('interval')}`);
    return (answers[symbol] ?? (() => chart()))();
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const signedIn = (test) => test.set('Authorization', 'Bearer made-up');
const load = async () => {
  const { status, body } = await signedIn(request(app).get('/api/predictions'));
  expect(status).toBe(200);
  return body;
};
const make = (body) => signedIn(request(app).post('/api/predictions')).send({ symbol: 'AAPL', direction: 'up', horizonDays: 20, ...body });
const withdraw = (id) => signedIn(request(app).post(`/api/predictions/${id}/withdraw`));

describe('/api/predictions', () => {
  it('needs a signed-in user', async () => {
    const api = request(app);
    const answersWithout = await Promise.all([
      api.get('/api/predictions'), api.post('/api/predictions').send({}), api.post('/api/predictions/call-1/withdraw'),
    ]);
    expect(answersWithout.map((response) => response.status)).toEqual([401, 401, 401]);
    expect(supabaseAdmin.from).not.toHaveBeenCalled();
  });

  it('takes 30 requests a minute from one account', async () => {
    for (let i = 0; i < 30; i += 1) await load();
    const refused = await make();
    expect(refused.status).toBe(429);
    expect(refused.body).toEqual({ error: 'You can load or change predictions 30 times a minute. Try again in a minute.' });
  });
});

describe('POST /api/predictions', () => {
  it('saves the price, the exchange day and the due date it looked up, and nothing the browser sent for them', async () => {
    answers.AAPL = () => chart({ '2026-12-24': 273.5 });
    const response = await make({
      symbol: ' aapl ', note: '  New phones sell well.  ',
      user_id: 'somebody-else', startPrice: 1, start_price: 1, priceDate: '2020-01-01', price_date: '2020-01-01',
      targetDate: '2020-01-02', target_date: '2020-01-02', secondOpinion: 'up', second_opinion: 'up', outcome: 'right',
    });
    // Twenty sessions from Thursday 24 December: 25 December, 1 January and 18 January are holidays.
    expect(saves).toEqual([{
      user_id: user, symbol: 'AAPL', direction: 'up', horizon: 20, price_date: '2026-12-24', start_price: 273.5,
      target_date: '2027-01-26', note: 'New phones sell well.', second_opinion: null,
    }]);
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ row: {
      id: 'new-call', symbol: 'AAPL', direction: 'up', horizonDays: 20, priceDate: '2026-12-24', startPrice: 273.5, targetDate: '2027-01-26',
      note: 'New phones sell well.', secondOpinion: null, status: 'open', actualPrice: null, actualDate: null, changePercent: null,
      createdAt: '2026-12-26T12:00:00+00:00',
    } });
  });

  it('counts from the newest price, also while the exchange is open', async () => {
    vi.setSystemTime(new Date('2026-12-28T16:00:00Z'));
    answers.AAPL = () => chart({ '2026-12-28': 275 }, { to: '2026-12-28' });
    const { body } = await make({ horizonDays: 5 });
    // Monday the 28th and five sessions on: 29, 30, 31, 4 January, 5 January.
    expect(body.row).toMatchObject({ priceDate: '2026-12-28', startPrice: 275, targetDate: '2027-01-05' });
  });

  it('counts from the last day that has a price', async () => {
    answers.AAPL = () => chart({ '2026-12-23': 271, '2026-12-24': null });
    expect((await make({ horizonDays: 5 })).body.row).toMatchObject({ priceDate: '2026-12-23', startPrice: 271, targetDate: '2026-12-31' });
  });

  it('saves the start price in the shares of its day when a split is listed for a later one', async () => {
    // Yahoo restates every price as soon as it lists the split on Monday: this 100 was 1,000 a share on Thursday.
    const splits = tenForOne('2026-12-28');
    answers.AAPL = () => chart({}, { splits });
    expect((await make({ horizonDays: 5 })).body.row).toMatchObject({ priceDate: '2026-12-24', startPrice: 1000, targetDate: '2027-01-04' });
    vi.setSystemTime(new Date('2027-01-05T12:00:00Z'));
    answers.AAPL = () => chart({ '2027-01-04': 114 }, { splits, to: '2027-01-04' });
    expect((await load()).rows[0]).toMatchObject({ status: 'right', startPrice: 1000, actualPrice: 1140, changePercent: expect.closeTo(14, 10) });
  });

  it('saves nothing when the provider does not list splits, because the price could be in other shares', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'made-up');
    globalThis.fetch.mockImplementation(twelveDataOnly);
    const response = await make({ horizonDays: 5 });
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      error: 'It could not be checked whether this stock has split, so your call was not saved. Please try again shortly.', code: 'PROVIDER_UNAVAILABLE',
    });
    expect(saves).toEqual([]);
  });

  it('does not ask to try again when the chosen price source never lists splits', async () => {
    vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    vi.stubEnv('TWELVE_DATA_API_KEY', 'made-up');
    globalThis.fetch.mockImplementation(twelveDataOnly);
    const response = await make({ horizonDays: 5 });
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      error: "This site's price source does not list stock splits, so predictions cannot be saved.", code: 'PROVIDER_UNAVAILABLE',
    });
    expect(saves).toEqual([]);
    // Yahoo answers when Twelve Data has no prices, and its splits are known.
    globalThis.fetch.mockImplementation(async (target) => (new URL(target).hostname === 'api.twelvedata.com' ? DOWN() : chart()));
    expect((await make({ horizonDays: 5 })).status).toBe(201);
  });

  it.each([
    ['BTC-USD', { to: '2026-12-26', zone: 'UTC', opensUtc: 0, weekends: true }, '2026-12-26', '2026-12-31'],
    ['7203.T', { to: '2026-12-25', zone: 'Asia/Tokyo', opensUtc: 0 }, '2026-12-25', '2027-01-01'],
  ])('dates a call on %s by its own calendar', async (symbol, options, priceDate, targetDate) => {
    answers[symbol] = () => chart({}, options);
    expect((await make({ symbol, horizonDays: 5 })).body.row).toMatchObject({ symbol, priceDate, targetDate });
    // Five days need not hold a Saturday, which is how a coin is told from a stock.
    expect(periods).toEqual(['3mo 1d']);
  });

  const tickerRule = 'Enter a ticker of 1 to 20 letters, digits, dots, hyphens, ^ or =.';
  const horizonRule = 'Choose 5, 20 or 60 trading days.';
  const noteRule = 'A note is text of up to 280 characters.';
  it.each([
    ['no ticker', { symbol: undefined }, tickerRule],
    ['a ticker that is not text', { symbol: ['AAPL'] }, tickerRule],
    ['a ticker with other signs', { symbol: 'AA/PL' }, tickerRule],
    ['another direction', { direction: 'sideways' }, 'Choose up or down.'],
    ['another horizon', { horizonDays: 7 }, horizonRule],
    ['a horizon that is text', { horizonDays: '20' }, horizonRule],
    ['a note of 281 characters', { note: 'x'.repeat(281) }, noteRule],
    ['a note that is not text', { note: { a: 1 } }, noteRule],
  ])('refuses %s and says what is allowed', async (_label, body, error) => {
    const response = await make(body);
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error });
    expect([asked, saves]).toEqual([[], []]);
  });

  it('takes a note of 280 characters, and saves a blank one as none', async () => {
    expect((await make({ note: ` ${'x'.repeat(280)} ` })).body.row.note).toHaveLength(280);
    expect((await make({ note: '   ', horizonDays: 5 })).body.row.note).toBeNull();
  });

  it('says so when nobody knows the ticker', async () => {
    answers.ZZZZQ = UNKNOWN;
    const response = await make({ symbol: 'zzzzq' });
    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: 'No stock found for "ZZZZQ". Check the ticker or search by company name.', code: 'SYMBOL_NOT_FOUND',
    });
    expect(saves).toEqual([]);
  });

  it('saves nothing when there is no price to start from', async () => {
    answers.AAPL = DOWN;
    const response = await make();
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      error: 'The price could not be loaded, so your call was not saved. Please try again shortly.', code: 'PROVIDER_UNAVAILABLE',
    });
    expect(saves).toEqual([]);
  });

  it('holds one open call for a stock and horizon', async () => {
    tables.user_predictions = [
      call({ id: 'mine', horizon: 20, ...OPEN }),
      call({ id: 'theirs', user_id: 'somebody-else', horizon: 5, ...OPEN }),
      call({ id: 'over', horizon: 60, withdrawn_at: '2026-12-25T12:00:00Z' }),
    ];
    const refused = await make({ direction: 'down' });
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: 'You already have an open 1 month call on AAPL. Withdraw it first.' });
    expect((await make({ horizonDays: 5 })).status).toBe(201);
    expect((await make({ horizonDays: 60 })).status).toBe(201);
    expect((await make({ horizonDays: 5 })).body.error).toBe('You already have an open 1 week call on AAPL. Withdraw it first.');
    expect((await make({ horizonDays: 60 })).body.error).toBe('You already have an open 3 month call on AAPL. Withdraw it first.');
  });

  it('holds 100 open calls', async () => {
    tables.user_predictions = [
      ...Array.from({ length: 99 }, (_, i) => call({ id: `open-${i}`, symbol: `OPEN${i}`, ...OPEN })),
      call({ id: 'withdrawn', withdrawn_at: '2026-12-25T12:00:00Z' }),
      call({ id: 'marked', outcome: 'right', graded_at: '2026-12-18T12:00:00Z' }),
      call({ id: 'theirs', user_id: 'somebody-else', ...OPEN }),
    ];
    expect((await make()).status).toBe(201);
    const refused = await make({ symbol: 'MSFT' });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({ error: 'You have 100 open calls, and 100 is the most you can have. Withdraw one first.' });
    expect(saves).toHaveLength(1);
  });

  it('takes 100 calls in 24 hours, withdrawn ones included', async () => {
    const early = '2026-12-25T13:00:00+00:00'; // 23 hours ago
    tables.user_predictions = [
      ...Array.from({ length: 99 }, (_, i) => call({ id: `withdrawn-${i}`, created_at: early, withdrawn_at: '2026-12-25T13:01:00Z' })),
      call({ id: 'before', created_at: '2026-12-25T11:59:59+00:00', withdrawn_at: '2026-12-25T13:01:00Z' }),
      call({ id: 'theirs', user_id: 'somebody-else', created_at: early, ...OPEN }),
    ];
    expect((await make()).status).toBe(201);
    expect((await withdraw('new-call')).status).toBe(200);
    const refused = await make({ symbol: 'MSFT' });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({
      error: 'You made 100 calls in the last 24 hours, and 100 is the most you can make in that time. Withdrawn calls count too. Try again later.',
    });
    expect(asked).toEqual(['AAPL']);
    // They stay in the record, and make room only when a day has passed.
    expect((await load()).summary.withdrawn).toBe(101);
    vi.setSystemTime(new Date('2026-12-26T13:00:01Z'));
    expect((await make({ symbol: 'MSFT' })).status).toBe(201);
  });

  describe('beside TimesFM', () => {
    // Its price is 100 on the 23rd, and it says up for a week, down for a month and nothing for three months.
    const value = (day) => (day <= 5 ? 104 : day <= 20 ? 97 : 100);
    const forecast = (changes) => ({
      symbol: 'AAPL', model: 'timesfm-2.5', as_of: '2026-12-23', last_close: 100,
      points: Array.from({ length: 60 }, (_, i) => ({ value: value(i + 1) })), ...changes,
    });
    beforeEach(() => {
      tables.watchlists = [{ user_id: user, symbol: 'AAPL' }];
      tables.model_forecasts = [forecast()];
    });

    it.each([[5, 'up'], [20, 'down'], [60, null]])('saves what it says for %s days', async (horizonDays, view) => {
      expect((await make({ horizonDays })).body.row.secondOpinion).toBe(view);
      expect(saves[0].second_opinion).toBe(view);
    });

    it('compares its price for the due day with the price of the call, not with its own last price', async () => {
      // It said 101 from 100. The call starts at 105, so that is a fall, and the price ends between the two.
      tables.model_forecasts = [forecast({ points: Array.from({ length: 60 }, () => ({ value: 101 })) })];
      answers.AAPL = () => chart({ '2026-12-24': 105 });
      expect((await make({ direction: 'down', horizonDays: 5 })).body.row).toMatchObject({ startPrice: 105, secondOpinion: 'down' });
      vi.setSystemTime(new Date('2027-01-05T12:00:00Z'));
      answers.AAPL = () => chart({ '2027-01-04': 102 }, { to: '2027-01-04' });
      expect((await load()).summary).toMatchObject({
        graded: 1, right: 1, secondOpinion: { graded: 1, right: 1 }, alwaysUp: { graded: 1, right: 0 },
      });
    });

    it.each([
      ['the day of the price', '2026-12-24', 'up'],
      ['the session before', '2026-12-23', 'up'],
      ['two sessions before', '2026-12-22', null],
      ['three sessions before', '2026-12-21', null],
    ])('with a forecast from %s (%s) saves %s', async (_label, asOf, view) => {
      tables.model_forecasts = [forecast({ as_of: asOf })];
      expect((await make({ horizonDays: 5 })).status).toBe(201);
      expect(saves[0].second_opinion).toBe(view);
    });

    it('goes by the sessions of the stock, so that a holiday and a weekend do not make a forecast older', async () => {
      // Friday the 25th was a holiday, so for Monday the 28th Thursday the 24th is the session before.
      vi.setSystemTime(new Date('2026-12-28T16:00:00Z'));
      answers.AAPL = () => chart({ '2026-12-25': null }, { to: '2026-12-28' });
      tables.model_forecasts = [forecast({ as_of: '2026-12-24' })];
      expect((await make({ horizonDays: 5 })).body.row).toMatchObject({ priceDate: '2026-12-28', secondOpinion: 'up' });
    });

    it('has no view when the stock has split since its forecast', async () => {
      // It said 1,040 from 1,000. Since the split the same price is 100, which its 1,040 cannot be compared with.
      tables.model_forecasts = [forecast({ last_close: 1000, points: Array.from({ length: 60 }, () => ({ value: 1040 })) })];
      answers.AAPL = () => chart({}, { splits: tenForOne('2026-12-24') });
      expect((await make({ horizonDays: 5 })).status).toBe(201);
      expect(saves[0]).toMatchObject({ start_price: 100, second_opinion: null });
    });

    it('is compared in the same shares when a split is listed for a later day', async () => {
      // The call is saved at 1,000, in the shares of its day. The prices of today and the forecast are in the new ones.
      answers.AAPL = () => chart({}, { splits: tenForOne('2026-12-28') });
      expect((await make({ horizonDays: 5 })).body.row).toMatchObject({ startPrice: 1000, secondOpinion: 'up' });
    });

    it.each([
      ['the reader does not follow the stock', () => { tables.watchlists = [{ user_id: 'somebody-else', symbol: 'AAPL' }]; }],
      ['its forecast is too old', () => { tables.model_forecasts = [forecast({ as_of: '2026-12-01' })]; }],
      ['it has none', () => { tables.model_forecasts = []; }],
      ['its table cannot be read', () => { failures['select model_forecasts'] = { code: '42P01' }; }],
    ])('saves the call without its view when %s', async (_label, change) => {
      change();
      expect((await make({ horizonDays: 5 })).status).toBe(201);
      expect(saves[0].second_opinion).toBeNull();
    });
  });
});

describe('POST /api/predictions/:id/withdraw', () => {
  it('keeps the call as withdrawn', async () => {
    tables.user_predictions = [call({ id: 'mine', ...OPEN })];
    const response = await withdraw('mine');
    expect(response.status).toBe(200);
    expect(response.body.row).toMatchObject({ id: 'mine', symbol: 'AAPL', status: 'withdrawn' });
    expect(saves).toEqual([{ id: 'mine', withdrawn_at: '2026-12-26T12:00:00.000Z' }]);
    expect((await load()).rows.map((row) => [row.id, row.status])).toEqual([['mine', 'withdrawn']]);
  });

  it('does not find the call of somebody else', async () => {
    tables.user_predictions = [call({ id: 'theirs', user_id: 'somebody-else', ...OPEN })];
    for (const id of ['theirs', '0a1b2c3d-0000-4000-8000-000000000001']) {
      const response = await withdraw(id);
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: 'This call no longer exists.' });
    }
    expect(saves).toEqual([]);
  });

  it('does not find a call by an ID that cannot be one', async () => {
    failures['select user_predictions'] = { code: '22P02', message: 'invalid input syntax for type uuid: "nobodys"' };
    const response = await withdraw('nobodys');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'This call no longer exists.' });
    expect(saves).toEqual([]);
  });

  const notOpen = { error: 'This call is already marked or withdrawn. Reload the page to see it as it is now.' };

  it.each([
    ['is marked', { outcome: 'wrong', graded_at: '2026-12-18T12:00:00Z' }],
    ['is withdrawn already', { withdrawn_at: '2026-12-11T12:00:00Z' }],
  ])('refuses a call that %s', async (_label, changes) => {
    tables.user_predictions = [call({ id: 'mine', ...changes })];
    const response = await withdraw('mine');
    expect(response.status).toBe(409);
    expect(response.body).toEqual(notOpen);
    expect([asked, saves]).toEqual([[], []]);
  });

  it('marks a call that is due instead, so a wrong one cannot be taken back', async () => {
    answers.AAPL = () => chart({ '2026-12-17': 95 });
    tables.user_predictions = [call({ id: 'due' })];
    expect((await make({ horizonDays: 5 })).body.error).toBe('You already have an open 1 week call on AAPL. Withdraw it first.');
    const response = await withdraw('due');
    expect(response.status).toBe(409);
    expect(response.body).toEqual(notOpen);
    expect(saves).toEqual([{
      id: 'due', outcome: 'wrong', actual_price: 95, actual_date: '2026-12-17', change_percent: -5, graded_at: '2026-12-26T12:00:00.000Z',
    }]);
    // It is no longer in the way of a new one.
    expect((await make({ horizonDays: 5 })).status).toBe(201);
    expect((await load()).rows.map((row) => [row.id, row.status])).toEqual([['new-call', 'open'], ['due', 'wrong']]);
  });

  it('refuses a call that is due also when its result cannot be saved', async () => {
    answers.AAPL = () => chart({ '2026-12-17': 95 });
    tables.user_predictions = [call({ id: 'due' })];
    failures['update user_predictions'] = { code: '57014', message: 'canceling statement due to statement timeout' };
    const response = await withdraw('due');
    expect(response.status).toBe(409);
    expect(response.body).toEqual(notOpen);
  });

  it.each([
    ['AAPL', 'America/New_York', 14.5, '2026-12-24T21:19:00Z', '2026-12-24T21:20:00Z'],
    // Only New York's hours are known. Another session is over when the day is, here in Tokyo.
    ['7203.T', 'Asia/Tokyo', 0, '2026-12-24T14:59:00Z', '2026-12-24T15:00:00Z'],
  ])('on the due day takes a call on %s until the session is over', async (symbol, zone, opensUtc, before, after) => {
    answers[symbol] = () => chart({ '2026-12-24': 90 }, { zone, opensUtc });
    for (const [time, status] of [[before, 200], [after, 409]]) {
      vi.setSystemTime(new Date(time));
      tables.user_predictions = [call({ id: 'today', symbol, price_date: '2026-12-17', target_date: '2026-12-24' })];
      expect((await withdraw('today')).status).toBe(status);
    }
    expect(saves).toMatchObject([{ withdrawn_at: new Date(before).toISOString() }, { outcome: 'wrong', change_percent: -10 }]);
  });

  it('goes by the newest prices, not by those kept from loading the page', async () => {
    vi.setSystemTime(new Date('2026-12-24T21:19:00Z'));
    answers.AAPL = () => chart({ '2026-12-24': 90 });
    tables.user_predictions = [call({ id: 'today', price_date: '2026-12-17', target_date: '2026-12-24' })];
    expect((await load()).rows[0].status).toBe('open');
    // A minute later the session counts as over, and a wrong call can no longer be taken back.
    vi.setSystemTime(new Date('2026-12-24T21:20:00Z'));
    expect((await withdraw('today')).status).toBe(409);
    expect(saves).toMatchObject([{ id: 'today', outcome: 'wrong', actual_price: 90 }]);
  });

  it('takes a due call on a stock that no longer exists, which makes room for another', async () => {
    answers.GONE = UNKNOWN;
    tables.user_predictions = [
      ...Array.from({ length: 99 }, (_, i) => call({ id: `open-${i}`, symbol: `OPEN${i}`, ...OPEN })), call({ id: 'gone', symbol: 'GONE' }),
    ];
    expect((await make()).body.error).toBe('You have 100 open calls, and 100 is the most you can have. Withdraw one first.');
    const response = await withdraw('gone');
    expect(response.status).toBe(200);
    expect(response.body.row).toMatchObject({ id: 'gone', status: 'withdrawn', actualPrice: null });
    expect((await make()).status).toBe(201);
    // It stays in the record, counted as withdrawn.
    const { rows, summary } = await load();
    expect(rows.find((row) => row.id === 'gone').status).toBe('withdrawn');
    expect(summary).toMatchObject({ open: 100, withdrawn: 1, graded: 0 });
  });

  it('takes a due call when the prices come without the stock splits, which makes room for a new one', async () => {
    tables.user_predictions = [call({ id: 'due' })];
    const refused = await make({ horizonDays: 5 });
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: 'You already have an open 1 week call on AAPL. Withdraw it first.' });
    vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    vi.stubEnv('TWELVE_DATA_API_KEY', 'made-up');
    globalThis.fetch.mockImplementation(twelveDataOnly);
    const response = await withdraw('due');
    expect(response.status).toBe(200);
    expect(response.body.row).toMatchObject({ id: 'due', status: 'withdrawn' });
    vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
    globalThis.fetch.mockImplementation(async () => chart());
    expect((await make({ horizonDays: 5 })).status).toBe(201);
  });
});

describe('GET /api/predictions', () => {
  it('is empty for a new account', async () => {
    expect(await load()).toEqual({
      rows: [],
      summary: { open: 0, withdrawn: 0, graded: 0, right: 0, secondOpinion: { graded: 0, right: 0 }, alwaysUp: { graded: 0, right: 0 } },
      older: 0,
    });
  });

  /** Withdrawn calls, one an hour from the first of January, so older than any other call here. */
  const withdrawnCalls = (length) => Array.from({ length }, (_, i) => {
    const made = new Date(Date.parse('2026-01-01') + i * 3_600_000).toISOString();
    return call({ id: `call-${i}`, created_at: made, withdrawn_at: made });
  });

  it('gives the newest 200 calls of the reader, newest first, and says how many are older', async () => {
    tables.user_predictions = [...withdrawnCalls(203), call({ id: 'theirs', user_id: 'somebody-else' })];
    const { rows, summary, older } = await load();
    expect(rows).toHaveLength(200);
    expect([rows[0].id, rows.at(-1).id]).toEqual(['call-202', 'call-3']);
    expect([summary.withdrawn, older]).toEqual([203, 3]);
    expect(asked).toEqual([]);
  });

  it('counts every call the reader ever made in the summary', async () => {
    const marked = { graded_at: '2025-12-18T12:00:00Z', created_at: '2025-12-10T15:00:00+00:00' };
    tables.user_predictions = [
      ...withdrawnCalls(2300),
      // The oldest three. The price rose, fell and rose.
      call({ id: 'right', outcome: 'right', second_opinion: 'down', ...marked }),
      call({ id: 'wrong', outcome: 'wrong', second_opinion: 'down', ...marked }),
      call({ id: 'down', direction: 'down', outcome: 'wrong', ...marked }),
    ];
    const { rows, summary, older } = await load();
    expect(summary).toEqual({
      open: 0, withdrawn: 2300, graded: 3, right: 1, secondOpinion: { graded: 2, right: 1 }, alwaysUp: { graded: 3, right: 2 },
    });
    expect([rows.length, older]).toEqual([200, 2103]);
  });

  it('counts every call also when the database gives fewer at once than it is asked for', async () => {
    answerCap = 400;
    tables.user_predictions = withdrawnCalls(1300);
    const { summary, older } = await load();
    expect([summary.withdrawn, older]).toEqual([1300, 1100]);
  });

  it('marks a due call behind 200 newer ones', async () => {
    answers.AAPL = () => chart({ '2026-12-17': 105 });
    tables.user_predictions = [...withdrawnCalls(200), call({ id: 'due', created_at: '2025-12-31T15:00:00+00:00' })];
    const { rows, summary, older } = await load();
    expect(saves).toMatchObject([{ id: 'due', outcome: 'right', actual_price: 105 }]);
    expect(rows.map(({ id }) => id)).not.toContain('due');
    expect(summary).toMatchObject({ open: 0, withdrawn: 200, graded: 1, right: 1 });
    expect(older).toBe(1);
  });

  it('marks what is due, saves the result and shows it', async () => {
    answers.AAPL = () => chart({ '2026-12-17': 105 });
    tables.user_predictions = [
      call({ id: 'due', second_opinion: 'down', note: 'Why not' }),
      call({ id: 'due-down', horizon: 20, direction: 'down', price_date: '2026-11-18', target_date: '2026-12-17', created_at: '2026-11-18T15:00:00+00:00' }),
      call({ id: 'open', horizon: 60, ...OPEN, created_at: '2026-12-26T09:00:00+00:00' }),
    ];
    const { rows, summary } = await load();
    expect(rows.map((row) => [row.id, row.status])).toEqual([['open', 'open'], ['due', 'right'], ['due-down', 'wrong']]);
    expect(rows[1]).toEqual({
      id: 'due', symbol: 'AAPL', direction: 'up', horizonDays: 5, priceDate: '2026-12-10', startPrice: 100, targetDate: '2026-12-17',
      note: 'Why not', secondOpinion: 'down', status: 'right', actualPrice: 105, actualDate: '2026-12-17', changePercent: 5,
      createdAt: '2026-12-10T15:00:00+00:00',
    });
    expect(summary).toEqual({
      open: 1, withdrawn: 0, graded: 2, right: 1, secondOpinion: { graded: 1, right: 0 }, alwaysUp: { graded: 2, right: 2 },
    });
    const result = { actual_price: 105, actual_date: '2026-12-17', change_percent: 5, graded_at: '2026-12-26T12:00:00.000Z' };
    expect(saves).toEqual([{ id: 'due', outcome: 'right', ...result }, { id: 'due-down', outcome: 'wrong', ...result }]);
    expect(asked).toEqual(['AAPL']);

    // The next time the results are read, and no price is needed.
    expect(await load()).toEqual({ rows, summary, older: 0 });
    expect(asked).toEqual(['AAPL']);
  });

  it('is not misled by a 10 for 1 split since the call', async () => {
    answers.AAPL = () => chart({ '2026-12-17': 126 }, { splits: tenForOne('2026-12-14') });
    tables.user_predictions = [call({ id: 'due', start_price: 1200 })];
    // Both prices are in the shares of the call: 126 today was 1,260 then.
    expect((await load()).rows[0]).toMatchObject({ status: 'right', startPrice: 1200, actualPrice: 1260, changePercent: 5 });
    expect(saves).toMatchObject([{ id: 'due', actual_price: 1260, change_percent: 5 }]);
    // A call can wait for years until its reader comes back, and every split since then counts.
    expect(periods).toEqual(['5y 1d']);
  });

  it('leaves alone a call that is marked or withdrawn while the prices load', async () => {
    tables.user_predictions = [call({ id: 'marked' }), call({ id: 'withdrawn', horizon: 20, price_date: '2026-11-18' })];
    const marked = { outcome: 'wrong', actual_price: 90, graded_at: '2026-12-26T11:59:59Z' };
    answers.AAPL = () => {
      Object.assign(tables.user_predictions[0], marked);
      tables.user_predictions[1].withdrawn_at = '2026-12-26T11:59:59Z';
      return chart({ '2026-12-17': 105 });
    };
    await load();
    expect(saves).toEqual([]);
    expect(tables.user_predictions).toMatchObject([marked, { outcome: null, graded_at: null }]);
  });

  it('still answers when a result cannot be saved', async () => {
    answers.AAPL = () => chart({ '2026-12-17': 105 });
    tables.user_predictions = [call({ id: 'due' })];
    failures['update user_predictions'] = { code: '57014', message: 'canceling statement due to statement timeout' };
    const { rows, summary } = await load();
    expect(rows[0]).toMatchObject({ status: 'right', actualPrice: 105 });
    expect(summary).toMatchObject({ graded: 1, right: 1 });
  });

  it('marks the others when a price is missing, and says which calls wait', async () => {
    answers = { GONE: UNKNOWN, DOWN, AAPL: () => chart({ '2026-12-17': 105 }) };
    tables.user_predictions = ['GONE', 'DOWN', 'AAPL'].map((symbol) => call({ id: symbol, symbol }));
    const { rows, summary } = await load();
    expect(rows.map((row) => [row.id, row.status, row.actualPrice])).toEqual([['GONE', 'waiting', null], ['DOWN', 'waiting', null], ['AAPL', 'right', 105]]);
    expect(summary).toMatchObject({ open: 2, graded: 1, right: 1 });
    expect(saves.map((save) => save.id)).toEqual(['AAPL']);
  });

  it('waits when the prices come without the stock splits', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'made-up');
    // A tenth of the price may be a split or a fall.
    globalThis.fetch.mockImplementation(twelveDataOnly);
    tables.user_predictions = [call({ id: 'due' })];
    expect((await load()).rows[0]).toMatchObject({ status: 'waiting', actualPrice: null });
    expect(saves).toEqual([]);
  });

  it('on the due day a call is open until the session has closed', async () => {
    tables.user_predictions = [call({ id: 'today', price_date: '2026-12-17', target_date: '2026-12-24' })];
    vi.setSystemTime(new Date('2026-12-24T16:00:00Z'));
    answers.AAPL = () => chart({ '2026-12-24': 90 });
    expect((await load()).rows[0].status).toBe('open');
    vi.setSystemTime(new Date('2026-12-24T16:06:00Z'));
    answers.AAPL = DOWN;
    expect((await load()).rows[0].status).toBe('waiting');
    expect(saves).toEqual([]);
    vi.setSystemTime(new Date('2026-12-24T21:30:00Z'));
    answers.AAPL = () => chart({ '2026-12-24': 103 });
    expect((await load()).rows[0]).toMatchObject({ status: 'right', changePercent: 3 });
  });

  it('waits when the stock has had no price since the due day', async () => {
    answers.AAPL = () => chart({}, { to: '2026-12-15' });
    tables.user_predictions = [call({ id: 'halted' })];
    expect((await load()).rows[0].status).toBe('waiting');
  });

  it('looks up each stock once, and 20 stocks at most', async () => {
    tables.user_predictions = Array.from({ length: 22 }, (_, i) => [
      call({ id: `week-${i}`, symbol: `MANY${i}` }), call({ id: `month-${i}`, symbol: `MANY${i}`, horizon: 20, price_date: '2026-11-18' }),
    ]).flat();
    const { rows } = await load();
    expect([asked.length, new Set(asked).size]).toEqual([20, 20]);
    expect(rows.filter((row) => row.status === 'unchanged').map((row) => row.symbol).toSorted()).toEqual([...asked, ...asked].toSorted());
    expect(rows.filter((row) => row.status === 'waiting')).toHaveLength(4);
    // The rest gets its turn the next time.
    expect((await load()).rows.filter((row) => row.status === 'unchanged')).toHaveLength(44);
    expect([asked.length, new Set(asked).size]).toEqual([22, 22]);
  });

  it('does not give the 20 places to the same stocks every time', async () => {
    answers = { ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`GONE${i}`, UNKNOWN])), AAPL: () => chart({ '2026-12-17': 105 }) };
    tables.user_predictions = Object.keys(answers).map((symbol) => call({ id: symbol, symbol }));
    // Each load leaves out one of the 21 stocks. That it is AAPL five times is less likely than one in four million.
    for (let i = 0; i < 5 && !saves.length; i += 1) await load();
    expect(saves).toMatchObject([{ id: 'AAPL', outcome: 'right' }]);
  });

  it('asks for the prices of a stock once in five minutes', async () => {
    // Without a price since the due day the call stays due.
    answers.AAPL = () => chart({}, { to: '2026-12-15' });
    tables.user_predictions = [call({ id: 'halted' })];
    for (let i = 0; i < 10; i += 1) expect((await load()).rows[0].status).toBe('waiting');
    vi.setSystemTime(new Date('2026-12-26T12:04:59Z'));
    await load();
    expect(asked).toEqual(['AAPL']);
    vi.setSystemTime(new Date('2026-12-26T12:05:01Z'));
    answers.AAPL = DOWN;
    await load();
    // A failure is not kept.
    answers.AAPL = () => chart({ '2026-12-17': 105 });
    expect((await load()).rows[0].status).toBe('right');
    expect(asked).toEqual(['AAPL', 'AAPL', 'AAPL']);
  });

  it('does not take a price from before the close for the last one, also when it was kept until after', async () => {
    tables.user_predictions = [call({ id: 'today', price_date: '2026-12-17', target_date: '2026-12-24' })];
    vi.setSystemTime(new Date('2026-12-24T21:18:00Z'));
    answers.AAPL = () => chart({ '2026-12-24': 90 });
    expect((await load()).rows[0].status).toBe('open');
    answers.AAPL = () => chart({ '2026-12-24': 103 });
    vi.setSystemTime(new Date('2026-12-24T21:22:00Z'));
    expect((await load()).rows[0].status).toBe('open');
    vi.setSystemTime(new Date('2026-12-24T21:24:00Z'));
    expect((await load()).rows[0]).toMatchObject({ status: 'right', actualPrice: 103 });
  });

  it('stops after 20 seconds and answers with what it has', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: new Date('2026-12-26T12:00:00Z') });
    const reached = Promise.withResolvers();
    answers = { SLOW: () => { reached.resolve(); return new Promise(() => {}); }, AAPL: () => chart({ '2026-12-17': 105 }) };
    tables.user_predictions = ['AAPL', 'SLOW'].map((symbol) => call({ id: symbol, symbol }));
    let answered = false;
    const response = load().finally(() => { answered = true; });
    await reached.promise;
    await vi.advanceTimersByTimeAsync(19_999);
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await response).rows.map((row) => [row.id, row.status])).toEqual([['AAPL', 'right'], ['SLOW', 'waiting']]);
  });
});

describe('when the database does not answer', () => {
  it.each([
    ['loading the calls', () => signedIn(request(app).get('/api/predictions'))],
    ['saving a call', () => make()],
    ['withdrawing one', () => withdraw('mine')],
  ])('gives up after five seconds: %s', { timeout: 1000 }, async (_label, ask) => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort());
    isStuck = true;
    const response = await ask();
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Something went wrong on the server. Please try again.' });
    expect(new Set(AbortSignal.timeout.mock.calls.flat())).toEqual(new Set([5000]));
  });

  it('waits for a call or a withdrawal to be saved, which may have happened when the answer is late', async () => {
    expect((await make()).status).toBe(201);
    expect((await withdraw('new-call')).status).toBe(200);
    expect(saves).toHaveLength(2);
    expect(limited).toContain('select user_predictions');
    expect(limited).not.toContain('insert user_predictions');
    expect(limited).not.toContain('update user_predictions');
  });
});

describe('before backend/sql/my_page.sql has been run', () => {
  it.each(['42P01', 'PGRST205', '42703', 'PGRST204'])('says that predictions are not set up, and logs it (%s)', async (code) => {
    for (const action of ['select', 'insert', 'update']) failures[`${action} user_predictions`] = { code, message: 'user_predictions is missing' };
    expect(await load()).toEqual({
      rows: [],
      summary: { open: 0, withdrawn: 0, graded: 0, right: 0, secondOpinion: { graded: 0, right: 0 }, alwaysUp: { graded: 0, right: 0 } },
      notSetUp: true,
      older: 0,
    });
    for (const response of [await make(), await withdraw('mine')]) {
      expect(response.status).toBe(503);
      expect(response.body).toEqual({ error: 'Predictions are not set up on this site yet, so nothing was saved.', code: 'NOT_SET_UP' });
    }
    expect(console.warn.mock.calls).toEqual(['GET /api/predictions', 'POST /api/predictions', 'POST /api/predictions/:id/withdraw']
      .map((route) => [`${route} is not set up (${code}):`, 'user_predictions is missing']));
  });

  it('does not say so for other trouble with the database', async () => {
    for (const action of ['select', 'insert', 'update']) failures[`${action} user_predictions`] = { code: '57014', message: 'private detail' };
    for (const response of [await signedIn(request(app).get('/api/predictions')), await make(), await withdraw('mine')]) {
      expect(response.status).toBe(500);
      expect(response.body).toEqual({ error: 'Something went wrong on the server. Please try again.' });
    }
  });
});
