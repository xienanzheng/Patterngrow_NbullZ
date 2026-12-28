import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

function authenticatedUser() {
  return vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({
    data: { user: { id: 'user-1' } },
    error: null,
  });
}

/** The saved rows of a user, in the order the database gives them. */
function savedRows(rows = []) {
  const query = { then: (resolve) => resolve({ data: rows, error: null }) };
  query.select = vi.fn(() => query);
  query.eq = vi.fn(() => query);
  query.order = vi.fn(() => query);
  return query;
}
const NEWEST_FIRST = [['inserted_at', { ascending: false }], ['id']];

const chart = (closes) => new Response(JSON.stringify({ chart: { result: [{
  timestamp: closes.map((_, i) => Date.parse('2026-12-21T14:30:00Z') / 1000 + i * 86_400),
  meta: { currency: 'USD', exchangeTimezoneName: 'America/New_York' },
  indicators: { quote: [{ close: closes }] },
}] } }));

// Answers each price request by ticker. Prices are cached for five minutes, so tests use different tickers.
let priceRequests;
const prices = (answer) => {
  priceRequests = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
    const url = new URL(target);
    expect(url.pathname).toMatch(/^\/v8\/finance\/chart\//);
    const symbol = decodeURIComponent(url.pathname.split('/').at(-1));
    priceRequests.push(symbol);
    return answer(symbol);
  });
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
  vi.stubEnv('TWELVE_DATA_API_KEY', '');
  prices(() => chart([100, 101]));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/watchlist', () => {

  it('returns 409 without inserting when the normalized symbol already exists', async () => {
    authenticatedUser();
    const saved = savedRows([{ id: 'watchlist-1', symbol: 'AAPL' }]);
    const from = vi.spyOn(supabaseAdmin, 'from').mockReturnValue(saved);

    const res = await request(app)
      .post('/api/watchlist')
      .set('Authorization', 'Bearer fake-token')
      .send({ symbol: ' aapl ' });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'AAPL is already on your watchlist.' });
    expect(from).toHaveBeenCalledTimes(1);
    expect(saved.eq.mock.calls).toEqual([['user_id', 'user-1']]);
  });

  it('knows a ticker saved under its old spelling', async () => {
    authenticatedUser();
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue(savedRows([{ id: 'watchlist-1', symbol: 'BRK.B' }]));
    const res = await request(app).post('/api/watchlist').set('Authorization', 'Bearer fake-token').send({ symbol: 'brk-b' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'BRK-B is already on your watchlist.' });
  });

  it('returns 409 when the unique constraint catches a concurrent insert', async () => {
    authenticatedUser();
    const single = vi.fn().mockResolvedValue({ data: null, error: { code: '23505' } });
    const insert = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({ single }),
    });
    vi.spyOn(supabaseAdmin, 'from')
      .mockReturnValueOnce(savedRows())
      .mockReturnValueOnce({ insert });

    const res = await request(app)
      .post('/api/watchlist')
      .set('Authorization', 'Bearer fake-token')
      .send({ symbol: 'MSFT' });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'MSFT is already on your watchlist.' });
    expect(insert).toHaveBeenCalledWith({ symbol: 'MSFT', user_id: 'user-1' });
  });

  it('creates a normalized symbol when it is not already present', async () => {
    authenticatedUser();
    const row = { id: 'watchlist-2', symbol: 'BRK-B', inserted_at: '2026-09-01T12:00:00.000Z' };
    const single = vi.fn().mockResolvedValue({ data: row, error: null });
    const insert = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({ single }),
    });
    vi.spyOn(supabaseAdmin, 'from')
      .mockReturnValueOnce(savedRows())
      .mockReturnValueOnce({ insert });

    const res = await request(app)
      .post('/api/watchlist')
      .set('Authorization', 'Bearer fake-token')
      .send({ symbol: 'brk.b' });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ row });
    expect(insert).toHaveBeenCalledWith({ symbol: 'BRK-B', user_id: 'user-1' });
  });

  const add = async (symbol, rows = []) => {
    authenticatedUser();
    const insert = vi.fn((row) => ({ select: () => ({ single: async () => ({ data: { id: 'new', ...row }, error: null }) }) }));
    vi.spyOn(supabaseAdmin, 'from').mockReturnValueOnce(savedRows(rows)).mockReturnValue({ insert });
    const response = await request(app).post('/api/watchlist').set('Authorization', 'Bearer fake-token').send({ symbol });
    return { response, insert };
  };

  it('holds 60 tickers, two spellings of one counted once', async () => {
    const rows = [...Array.from({ length: 59 }, (_, i) => ({ id: `${i}`, symbol: `FULL${i}` })), { id: 'again', symbol: 'full0' }];
    expect((await add('FULLA', rows)).response.status).toBe(201);
    const { response, insert } = await add('FULLB', [...rows, { id: 'last', symbol: 'FULL59' }]);
    expect(response.status).toBe(400);
    expect(response.body.error).toBe('Your watchlist has 60 tickers, and 60 is the most it can hold. Remove one first.');
    expect(insert).not.toHaveBeenCalled();
  });

  it('refuses a ticker nobody knows', async () => {
    prices(() => new Response('', { status: 404 }));
    const { response, insert } = await add('zzzzq');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: 'No stock found for "ZZZZQ". Check the ticker or search by company name.', code: 'SYMBOL_NOT_FOUND',
    });
    expect(insert).not.toHaveBeenCalled();
  });

  it('refuses text that cannot be a ticker without asking for a price', async () => {
    const { response, insert } = await add('apple inc');
    expect(response.status).toBe(404);
    expect(priceRequests).toEqual([]);
    expect(insert).not.toHaveBeenCalled();
  });

  it.each([
    ['answers 500', 'DOWNA', () => new Response('', { status: 500 })],
    ['cannot be reached', 'DOWNB', () => { throw new Error('offline'); }],
  ])('still saves when Yahoo %s', async (_label, symbol, answer) => {
    prices(answer);
    const { response, insert } = await add(symbol);
    expect(response.status).toBe(201);
    expect(insert).toHaveBeenCalledWith({ symbol, user_id: 'user-1' });
  });
});

describe('a watchlist saved partly before tickers were normalised', () => {
  // Newest first. Berkshire is there twice, once under each spelling.
  const rows = [
    { id: 'c', symbol: 'BRK.B', inserted_at: '2026-12-03T00:00:00Z' },
    { id: 'b', symbol: 'aapl', inserted_at: '2026-12-02T00:00:00Z' },
    { id: 'a', symbol: 'BRK-B', inserted_at: '2026-12-01T00:00:00Z' },
  ];
  beforeEach(authenticatedUser);

  it('lists each ticker once, under its normal name', async () => {
    const saved = savedRows(rows);
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue(saved);
    const res = await request(app).get('/api/watchlist').set('Authorization', 'Bearer fake-token');
    expect(res.status).toBe(200);
    expect(res.body.rows).toEqual([{ ...rows[0], symbol: 'BRK-B' }, { ...rows[1], symbol: 'AAPL' }]);
    expect(saved.order.mock.calls).toEqual(NEWEST_FIRST);
  });

  it.each([
    ['both spellings of a ticker', 'c', ['c', 'a']],
    ['one ticker', 'b', ['b']],
  ])('removes %s', async (_label, id, removed) => {
    const remove = { eq: vi.fn(() => remove), in: vi.fn(async () => ({ error: null })) };
    vi.spyOn(supabaseAdmin, 'from').mockReturnValueOnce(savedRows(rows)).mockReturnValue({ delete: () => remove });
    const res = await request(app).delete(`/api/watchlist/${id}`).set('Authorization', 'Bearer fake-token');
    expect(res.status).toBe(204);
    expect(remove.eq.mock.calls).toEqual([['user_id', 'user-1']]);
    expect(remove.in.mock.calls).toEqual([['id', removed]]);
  });

  it('removes nothing for a row that is not the user\'s', async () => {
    const from = vi.spyOn(supabaseAdmin, 'from').mockReturnValue(savedRows(rows));
    const res = await request(app).delete('/api/watchlist/someone-else').set('Authorization', 'Bearer fake-token');
    expect(res.status).toBe(204);
    expect(from).toHaveBeenCalledTimes(1);
  });
});

describe('GET /api/watchlist', () => {
  afterEach(() => vi.useRealTimers());

  // My page waits for this list before it asks for the prices.
  it('is an error when the list does not arrive within five seconds', async () => {
    authenticatedUser();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reached = Promise.withResolvers();
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue(Object.assign(savedRows(), { then: () => reached.resolve() }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let response;
    request(app).get('/api/watchlist').set('Authorization', 'Bearer fake-token').then((answer) => { response = answer; });
    await reached.promise;
    await vi.advanceTimersByTimeAsync(4_999);
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(response).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(response).toBeDefined());
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Something went wrong on the server. Please try again.' });
  });
});

describe('GET /api/watchlist/quotes', () => {
  let saved;
  const quotes = async (symbols) => {
    authenticatedUser();
    saved = savedRows(symbols.map((symbol) => ({ symbol })));
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue(saved);
    const response = await request(app).get('/api/watchlist/quotes').set('Authorization', 'Bearer fake-token');
    expect(response.status).toBe(200);
    return response.body;
  };

  it('needs a signed-in user', async () => {
    expect((await request(app).get('/api/watchlist/quotes')).status).toBe(401);
    expect(priceRequests).toEqual([]);
  });

  it('returns the latest price and its change, and keeps going past a bad ticker', async () => {
    prices((symbol) => ({
      QUOTEA: () => chart([100, 80, 100, null]), // The newest day has no price yet.
      QUOTEB: () => chart([50]),
      'BF-B': () => chart([500, 495]),
      QUOTEQ: () => new Response('', { status: 404 }),
      QUOTED: () => new Response('private upstream detail', { status: 500 }),
    })[symbol]());
    const body = await quotes(['QUOTEA', 'QUOTEB', 'BF.B', 'QUOTEQ', 'QUOTED']);
    expect(Date.parse(body.fetchedAt)).not.toBeNaN();
    const blank = { price: null, changePercent: null, currency: null, asOf: null };
    expect(body.rows).toEqual([
      { symbol: 'QUOTEA', price: 100, changePercent: 25, currency: 'USD', asOf: '2026-12-23T14:30:00.000Z', status: 'ok' },
      { symbol: 'QUOTEB', price: 50, changePercent: null, currency: 'USD', asOf: '2026-12-21T14:30:00.000Z', status: 'ok' },
      // Saved before tickers were normalised.
      { symbol: 'BF-B', price: 495, changePercent: -1, currency: 'USD', asOf: '2026-12-22T14:30:00.000Z', status: 'ok' },
      { symbol: 'QUOTEQ', ...blank, status: 'not_found' },
      { symbol: 'QUOTED', ...blank, status: 'unavailable' },
    ]);
  });

  it('covers 60 symbols, six requests at a time', async () => {
    let active = 0;
    let most = 0;
    prices(async () => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((resolve) => { setTimeout(resolve, 1); });
      active -= 1;
      return chart([100, 101]);
    });
    // 65 rows, one of them a ticker saved twice: 64 tickers, so 4 are left out.
    const body = await quotes([...Array.from({ length: 64 }, (_, i) => `MANY${i}`), 'many0']);
    expect(body.rows.map((row) => row.symbol)).toEqual(Array.from({ length: 60 }, (_, i) => `MANY${i}`));
    expect(body.omitted).toBe(4);
    expect(saved.order.mock.calls).toEqual(NEWEST_FIRST);
    expect(body.rows.every((row) => row.status === 'ok')).toBe(true);
    expect(most).toBe(6);
  });

  it('asks again after five minutes, but at once when the last try failed', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T22:00:00Z') });
    try {
      prices((symbol) => (symbol === 'CACHEA' ? chart([1, 2]) : new Response('', { status: 500 })));
      expect((await quotes(['CACHEA', 'CACHEB'])).omitted).toBe(0);
      await quotes(['CACHEA', 'CACHEB']);
      expect(priceRequests).toEqual(['CACHEA', 'CACHEB', 'CACHEB']);
      vi.setSystemTime(new Date('2026-12-23T22:05:01Z'));
      await quotes(['CACHEA']);
      expect(priceRequests.at(-1)).toBe('CACHEA');
      expect(priceRequests).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
