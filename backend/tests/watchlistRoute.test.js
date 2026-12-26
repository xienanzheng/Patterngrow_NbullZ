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

function lookupResult(data = null, error = null) {
  const maybeSingle = vi.fn().mockResolvedValue({ data, error });
  const symbolEq = vi.fn().mockReturnValue({ maybeSingle });
  const userEq = vi.fn().mockReturnValue({ eq: symbolEq });
  return {
    query: { select: vi.fn().mockReturnValue({ eq: userEq }) },
    maybeSingle,
    symbolEq,
    userEq,
  };
}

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
    const lookup = lookupResult({ id: 'watchlist-1' });
    const from = vi.spyOn(supabaseAdmin, 'from').mockReturnValue(lookup.query);

    const res = await request(app)
      .post('/api/watchlist')
      .set('Authorization', 'Bearer fake-token')
      .send({ symbol: ' aapl ' });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'AAPL is already on your watchlist.' });
    expect(from).toHaveBeenCalledTimes(1);
    expect(lookup.userEq).toHaveBeenCalledWith('user_id', 'user-1');
    expect(lookup.symbolEq).toHaveBeenCalledWith('symbol', 'AAPL');
  });

  it('returns 409 when the unique constraint catches a concurrent insert', async () => {
    authenticatedUser();
    const lookup = lookupResult();
    const single = vi.fn().mockResolvedValue({ data: null, error: { code: '23505' } });
    const insert = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({ single }),
    });
    vi.spyOn(supabaseAdmin, 'from')
      .mockReturnValueOnce(lookup.query)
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
    const lookup = lookupResult();
    const row = { id: 'watchlist-2', symbol: 'BRK-B', inserted_at: '2026-09-01T12:00:00.000Z' };
    const single = vi.fn().mockResolvedValue({ data: row, error: null });
    const insert = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({ single }),
    });
    vi.spyOn(supabaseAdmin, 'from')
      .mockReturnValueOnce(lookup.query)
      .mockReturnValueOnce({ insert });

    const res = await request(app)
      .post('/api/watchlist')
      .set('Authorization', 'Bearer fake-token')
      .send({ symbol: 'brk.b' });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ row });
    expect(insert).toHaveBeenCalledWith({ symbol: 'BRK-B', user_id: 'user-1' });
  });

  const add = async (symbol) => {
    authenticatedUser();
    const insert = vi.fn((row) => ({ select: () => ({ single: async () => ({ data: { id: 'new', ...row }, error: null }) }) }));
    vi.spyOn(supabaseAdmin, 'from').mockReturnValueOnce(lookupResult().query).mockReturnValue({ insert });
    const response = await request(app).post('/api/watchlist').set('Authorization', 'Bearer fake-token').send({ symbol });
    return { response, insert };
  };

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

describe('GET /api/watchlist/quotes', () => {
  const quotes = async (symbols) => {
    authenticatedUser();
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue({
      select: () => ({ eq: async () => ({ data: symbols.map((symbol) => ({ symbol })), error: null }) }),
    });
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
      // Saved before tickers were normalised: priced as BF-B, returned under the saved name.
      { symbol: 'BF.B', price: 495, changePercent: -1, currency: 'USD', asOf: '2026-12-22T14:30:00.000Z', status: 'ok' },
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
    const body = await quotes(Array.from({ length: 65 }, (_, i) => `MANY${i}`));
    expect(body.rows).toHaveLength(60);
    expect(body.rows.every((row) => row.status === 'ok')).toBe(true);
    expect(most).toBe(6);
  });

  it('asks again after five minutes, but at once when the last try failed', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T22:00:00Z') });
    try {
      prices((symbol) => (symbol === 'CACHEA' ? chart([1, 2]) : new Response('', { status: 500 })));
      await quotes(['CACHEA', 'CACHEB']);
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
