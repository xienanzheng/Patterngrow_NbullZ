import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

const fetchQuote = vi.fn();
const fetchYahooHistory = vi.fn();
vi.mock('../utils/marketData.js', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchQuote: (...args) => fetchQuote(...args),
  fetchYahooHistory: (...args) => fetchYahooHistory(...args),
}));

const app = (await import('../index.js')).default;
const { supabaseAdmin } = await import('../utils/supabaseClient.js');

const quotes = {
  AAPL: { regularMarketPrice: 200, currency: 'USD' },
  MSFT: { regularMarketPrice: 400, currency: 'USD' },
  '7203.T': { regularMarketPrice: 3000, currency: 'JPY' },
  'VOD.L': { regularMarketPrice: 75, currency: 'GBp' },
};
const position = (symbol, shares, cost_basis, opened_at = '2026-06-01') => ({
  id: symbol, symbol, shares, cost_basis, opened_at,
});
const spy = (date, close) => ({
  date: `${date}T14:30:00.000Z`, close, datePrecision: 'timestamp', exchangeTimezone: 'America/New_York',
});

let userNumber = 0;
let stored;
let insert;
const auth = (req) => req.set('Authorization', 'Bearer fake-token');
const list = async (positions) => {
  stored = positions;
  const res = await auth(request(app).get('/api/positions'));
  expect(res.status).toBe(200);
  return res.body;
};

beforeEach(() => {
  vi.restoreAllMocks();
  // The route allows 10 reads a minute per user, so each test is its own user.
  userNumber += 1;
  vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({ data: { user: { id: `user-${userNumber}` } }, error: null });
  insert = vi.fn((row) => ({ select: () => ({ single: async () => ({ data: { id: 'new', ...row }, error: null }) }) }));
  vi.spyOn(supabaseAdmin, 'from').mockImplementation(() => ({
    select: () => ({ eq: () => ({ order: async () => ({ data: stored, error: null }) }) }),
    insert,
  }));
  fetchQuote.mockImplementation(async (symbol) => {
    if (!quotes[symbol]) throw new Error('Quote not available.');
    return quotes[symbol];
  });
  fetchYahooHistory.mockResolvedValue([spy('2021-12-27', 400), spy('2026-06-01', 600), spy('2026-12-24', 660)]);
});

describe('GET /api/positions currencies (BT-E13)', () => {
  it('totals US dollars only and counts what it left out', async () => {
    // AAPL: 10 x 200 = 2000 against 10 x 150 = 1500, a gain of 500 (33.33%).
    // Toyota: 100 x 3000 = 300000 yen against 250000, a gain of 20%, never added to dollars.
    const { rows, summary } = await list([position('AAPL', 10, 150), position('7203.T', 100, 2500)]);
    expect(rows[0]).toMatchObject({ symbol: 'AAPL', currency: 'USD', value: 2000, pnl: 500 });
    expect(rows[1]).toMatchObject({ symbol: '7203.T', currency: 'JPY', price: 3000, cost: 250000, value: 300000, pnl: 50000 });
    expect(rows[1].pnlPct).toBeCloseTo(20, 9);
    expect(summary).toMatchObject({ totalCost: 1500, totalValue: 2000, totalPnl: 500, excludedFromTotals: 1, unpricedCount: 0 });
    expect(summary.totalPnlPct).toBeCloseTo(33.3333, 3);
  });

  it('reads a London price in pence as pounds', async () => {
    // 75 pence = 0.75 pounds. 1000 x 0.75 = 750 against 1000 x 0.70 = 700: +50 pounds, +7.14%.
    const { rows: [row], summary } = await list([position('VOD.L', 1000, 0.7)]);
    expect(row).toMatchObject({ currency: 'GBP', price: 0.75, value: 750 });
    expect(row.pnl).toBeCloseTo(50, 9);
    expect(row.pnlPct).toBeCloseTo(7.142857, 5);
    // Nothing here is in dollars, so there is no dollar total to show.
    expect(summary).toMatchObject({ totalCost: null, totalValue: null, totalPnl: null, totalPnlPct: null, excludedFromTotals: 1 });
  });

  it('keeps a US holding without a live price in the cost but not in the gain', async () => {
    // NVDA has no quote. Cost: 10 x 150 + 5 x 100 = 2000. Value and gain cover AAPL alone.
    const { rows, summary } = await list([position('AAPL', 10, 150), position('NVDA', 5, 100)]);
    expect(rows[1]).toMatchObject({ price: null, value: null, pnl: null, currency: 'USD' });
    expect(summary).toMatchObject({ totalCost: 2000, totalValue: 2000, totalPnl: 500, unpricedCount: 1, excludedFromTotals: 0 });
  });

  it('does not assume a foreign listing without a price is in dollars', async () => {
    const { rows, summary } = await list([position('AAPL', 10, 150), position('RY.TO', 5, 100)]);
    expect(rows[1].currency).toBeNull();
    expect(summary).toMatchObject({ totalCost: 1500, unpricedCount: 0, excludedFromTotals: 1 });
  });

  it('returns zeros, not gaps, when there are no positions', async () => {
    const { summary } = await list([]);
    expect(summary).toMatchObject({ totalCost: 0, totalValue: null, spyReturnPct: null, excludedFromTotals: 0 });
  });
});

describe('GET /api/positions SPY figure (BT-E5, BT-E18)', () => {
  it('measures from the first session on or after the earliest open date', async () => {
    // 600 on 1 June to 660 on 24 December is +10%.
    const body = await list([position('AAPL', 1, 150, '2026-08-01'), position('MSFT', 1, 300, '2026-05-30')]);
    expect(body.summary.spyReturnPct).toBeCloseTo(10, 9);
  });

  it('starts from the holdings in the gain, not from an older one left out of it', async () => {
    // AAPL gains 33.33% from 1 June 2026, when SPY went from 600 to 660: +10%.
    // From 2017, SPY went from 225 to 660: +193%, over years the gain does not cover.
    fetchYahooHistory.mockResolvedValue([spy('2017-01-03', 225), spy('2026-06-01', 600), spy('2026-12-24', 660)]);
    const apple = position('AAPL', 10, 150);
    for (const leftOut of [
      position('VOD.L', 1000, 0.7, '2017-01-03'), // in pounds
      position('NVDA', 5, 100, '2017-01-03'), // in dollars, but without a live price
    ]) {
      const { summary } = await list([apple, leftOut]);
      expect(summary.totalPnlPct).toBeCloseTo(33.3333, 3);
      expect(summary.spyReturnPct).toBeCloseTo(10, 9);
    }
  });

  it('is empty when no holding is in US dollars', async () => {
    expect((await list([position('VOD.L', 1000, 0.7)])).summary.spyReturnPct).toBeNull();
    expect(fetchYahooHistory).not.toHaveBeenCalled();
  });

  it.each(['2026-12-26', '2027-01-05'])('is empty when no session has followed %s', async (openedAt) => {
    expect((await list([position('AAPL', 1, 150, openedAt)])).summary.spyReturnPct).toBeNull();
  });

  it('is empty when no position has an open date', async () => {
    expect((await list([position('AAPL', 1, 150, null)])).summary.spyReturnPct).toBeNull();
  });

  it('is 0% on the first session', async () => {
    expect((await list([position('AAPL', 1, 150, '2026-12-24')])).summary.spyReturnPct).toBe(0);
  });

  it('uses the last session that has a price', async () => {
    fetchYahooHistory.mockResolvedValue([spy('2026-05-29', 500), spy('2026-06-01', null), spy('2026-06-02', 600), spy('2026-12-24', 660), spy('2026-12-26', null)]);
    expect((await list([position('AAPL', 1, 150)])).summary.spyReturnPct).toBeCloseTo(10, 9);
  });

  it('asks for daily bars, not the monthly ones Yahoo sends for max', async () => {
    await list([position('AAPL', 1, 150, '2015-03-02')]);
    expect(fetchYahooHistory).toHaveBeenCalledWith('SPY', '100y', '1d');
  });
});

describe('POST /api/positions open date (BT-E5)', () => {
  const add = (openedAt) => auth(request(app).post('/api/positions')).send({ symbol: 'aapl', shares: 1, costBasis: 100, openedAt });
  const daysFromNow = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  it('rejects a date that has not started anywhere yet', async () => {
    const res = await add(daysFromNow(2));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/future/i);
    expect(insert).not.toHaveBeenCalled();
  });

  it('accepts today', async () => {
    const res = await add(daysFromNow(0));
    expect(res.status).toBe(201);
    expect(insert.mock.calls[0][0]).toMatchObject({ symbol: 'AAPL', opened_at: daysFromNow(0) });
  });
});
