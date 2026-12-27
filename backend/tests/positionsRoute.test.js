import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

  it.each([
    ['VOD.L', 70, 'This cost may be in pence. The price here is in GBP. If so, press Edit and divide the cost by 100.'],
    ['VOD.L', 0.7, null], // in pounds
    ['VOD.L', 7, null], // in pounds, and down 89%
    ['AAPL', 20000, null], // a price that nothing was done to
  ])('points out a cost that may still be in hundredths: %s at %d', async (symbol, cost, notice) => {
    expect((await list([position(symbol, 1000, cost)])).rows[0].costNotice).toBe(notice);
  });

  it('tells a ticker nobody knows from a price that is only missing now', async () => {
    fetchQuote.mockImplementation(async (symbol) => {
      throw Object.assign(new Error('No price.'), symbol === 'ZZZZQ' ? { code: 'SYMBOL_NOT_FOUND' } : {});
    });
    const { rows } = await list([position('ZZZZQ', 1, 1), position('AAPL', 1, 1)]);
    expect(rows.map((row) => [row.price, row.notFound])).toEqual([[null, true], [null, false]]);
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

  it.each([
    ['BTC-USD', 'USD', { totalCost: 2000, unpricedCount: 1, excludedFromTotals: 0 }],
    ['BTC-EUR', 'EUR', { totalCost: 1500, unpricedCount: 0, excludedFromTotals: 1 }],
  ])('reads the currency of %s from its name when it has no price', async (symbol, currency, totals) => {
    // AAPL costs 10 x 150 = 1500; the coin 5 x 100 = 500, which counts only in dollars.
    const { rows, summary } = await list([position('AAPL', 10, 150), position(symbol, 5, 100)]);
    expect(rows[1]).toMatchObject({ currency, price: null });
    expect(summary).toMatchObject(totals);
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
    const { summary } = await list([position('VOD.L', 1000, 0.7)]);
    expect(summary).toMatchObject({ spyReturnPct: null, spyNote: 'Needs a US dollar holding with a price.' });
    expect(fetchYahooHistory).not.toHaveBeenCalledWith('SPY', expect.anything(), '1d');
  });

  it.each(['2026-12-26', '2027-01-05'])('is empty when no session has followed %s', async (openedAt) => {
    const { summary } = await list([position('AAPL', 1, 150, openedAt)]);
    expect(summary).toMatchObject({ spyReturnPct: null, spyNote: 'No trading day since the purchase date yet.' });
  });

  it('is empty when no position has an open date', async () => {
    const { summary } = await list([position('AAPL', 1, 150, null)]);
    expect(summary).toMatchObject({ spyReturnPct: null, spyNote: 'Needs a purchase date on at least one holding.' });
  });

  it('says so when the SPY prices are what is missing', async () => {
    fetchYahooHistory.mockRejectedValue(new Error('Yahoo is down'));
    const { summary } = await list([position('AAPL', 1, 150)]);
    expect(summary).toMatchObject({ totalValue: 200, spyReturnPct: null, spyNote: 'SPY prices could not be loaded.' });
  });

  it('is 0% on the first session', async () => {
    expect((await list([position('AAPL', 1, 150, '2026-12-24')])).summary).toMatchObject({ spyReturnPct: 0, spyNote: null });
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

describe('GET /api/positions splits (BT-E14)', () => {
  const NVDA_SPLITS = [
    { date: '2021-07-20T13:30:00.000Z', ratio: 4 },
    { date: '2024-06-10T13:30:00.000Z', ratio: 10 },
  ];
  const saved = async (symbol, created_at, splits) => {
    fetchQuote.mockResolvedValue({ regularMarketPrice: 120, currency: 'USD' });
    fetchYahooHistory.mockImplementation(async (asked) => {
      const history = [spy('2026-06-01', 600), spy('2026-12-24', 660)];
      if (asked === symbol && splits) Object.defineProperty(history, 'splits', { value: splits });
      return history;
    });
    return (await list([{ ...position(symbol, 10, 1200), created_at }])).rows[0];
  };

  it('points out a split after the position was saved and leaves the shares alone', async () => {
    const row = await saved('NVDC', '2024-01-02T10:00:00Z', NVDA_SPLITS);
    expect(row).toMatchObject({
      shares: 10, costBasis: 1200, value: 1200,
      splitNotice: 'Split listed after you saved this: 10 for 1 on 2024-06-10. Check your shares and cost per share.',
    });
  });

  it('names every one of them', async () => {
    expect((await saved('NVDB', '2020-01-02T10:00:00Z', NVDA_SPLITS)).splitNotice)
      .toBe('Splits listed after you saved this: 4 for 1 on 2021-07-20, 10 for 1 on 2024-06-10. Check your shares and cost per share.');
  });

  it('reads a reverse split', async () => {
    // 1 new share for 20 old ones is a ratio of 1/20.
    expect((await saved('RVRS', '2026-01-02T10:00:00Z', [{ date: '2026-06-10T13:30:00.000Z', ratio: 1 / 20 }])).splitNotice)
      .toMatch(/ 1 for 20 on 2026-06-10\./);
  });

  it('dates a split by the calendar of the exchange', async () => {
    // A Sydney session on 10 June starts at 10:00 there, 00:00 UTC; in summer time at 23:00 UTC the day before.
    fetchQuote.mockResolvedValue({ regularMarketPrice: 50, currency: 'AUD' });
    const history = [{ ...spy('2026-12-24', 50), exchangeTimezone: 'Australia/Sydney' }];
    Object.defineProperty(history, 'splits', { value: [{ date: '2026-02-09T23:00:00.000Z', ratio: 2 }] });
    fetchYahooHistory.mockResolvedValue(history);
    const { rows: [row] } = await list([{ ...position('SPLT.AX', 1, 100), created_at: '2026-01-02T10:00:00Z' }]);
    expect(row.splitNotice).toMatch(/ 2 for 1 on 2026-02-10\./);
  });

  it.each([
    ['saved after the split', 'AFTR', '2024-06-11T10:00:00Z', NVDA_SPLITS],
    ['without splits', 'NONE', '2020-01-02T10:00:00Z', []],
    ['from a provider that does not report splits', 'UNKN', '2020-01-02T10:00:00Z', undefined],
  ])('has no notice for a position %s', async (_label, symbol, createdAt, splits) => {
    expect((await saved(symbol, createdAt, splits)).splitNotice).toBeNull();
  });

  it('still lists the position when the splits cannot be read', async () => {
    fetchYahooHistory.mockRejectedValue(new Error('Yahoo is down'));
    const { rows } = await list([{ ...position('AAPL', 10, 150), created_at: '2020-01-02T10:00:00Z' }]);
    expect(rows).toEqual([expect.objectContaining({ symbol: 'AAPL', value: 2000, splitNotice: null })]);
  });

  it('has no notice for a split before the last edit', async () => {
    fetchYahooHistory.mockResolvedValue(Object.defineProperty([spy('2026-12-24', 660)], 'splits', { value: NVDA_SPLITS }));
    const { rows } = await list([
      { ...position('NVDE', 100, 120), created_at: '2024-01-02T10:00:00Z', updated_at: '2024-06-11T10:00:00Z' },
      { ...position('NVDF', 10, 1200), created_at: '2020-01-02T10:00:00Z', updated_at: '2024-01-02T10:00:00Z' },
      { ...position('NVDG', 10, 1200), created_at: '2024-01-02T10:00:00Z', updated_at: null },
    ]);
    const tenForOne = expect.stringContaining(': 10 for 1 on 2024-06-10.');
    expect(rows.map((row) => row.splitNotice)).toEqual([null, tenForOne, tenForOne]);
  });

  describe('when the holding is edited', () => {
    let update;
    const edit = async (failure) => {
      update = vi.fn((values) => {
        const result = failure && 'updated_at' in values
          ? { data: null, error: failure } : { data: { id: 'NVDA', ...values }, error: null };
        const chain = { eq: () => chain, select: () => ({ single: async () => result }) };
        return chain;
      });
      supabaseAdmin.from.mockImplementation(() => ({ update }));
      return auth(request(app).put('/api/positions/NVDA')).send({ shares: 100, costBasis: 120 });
    };

    it('records when, and leaves the day it was first saved alone', async () => {
      const before = Date.now();
      expect((await edit()).status).toBe(200);
      expect(update).toHaveBeenCalledTimes(1);
      const [{ updated_at: editedAt, ...values }] = update.mock.calls[0];
      expect(values).toEqual({ shares: 100, cost_basis: 120 });
      expect(Date.parse(editedAt)).toBeGreaterThanOrEqual(before);
    });

    it('still saves the numbers in a table without that column', async () => {
      const res = await edit({ code: 'PGRST204', message: "Could not find the 'updated_at' column of 'positions' in the schema cache" });
      expect(res.status).toBe(200);
      expect(update).toHaveBeenLastCalledWith({ shares: 100, cost_basis: 120 });
    });

    it('does not try again after any other error, and keeps the reason to the log', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = await edit({ code: '08006', message: 'connection failure' });
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: 'Something went wrong on the server. Please try again.' });
      expect(log.mock.calls[0]).toEqual(['PUT /api/positions failed:', 'connection failure']);
      expect(update).toHaveBeenCalledTimes(1);
    });

    it('answers 404 when the holding was removed in another tab', async () => {
      const res = await edit({ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'This holding no longer exists.' });
    });
  });
});

describe('POST /api/positions open date (BT-E5)', () => {
  const add = (openedAt) => auth(request(app).post('/api/positions')).send({ symbol: 'aapl', shares: 1, costBasis: 100, openedAt });

  // Still 26 December in New York and already the 27th in Tokyo.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T20:00:00Z') });
  });
  afterEach(() => vi.useRealTimers());

  it('rejects a date that has not started anywhere yet', async () => {
    const res = await add('2026-12-28');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/future/i);
    expect(insert).not.toHaveBeenCalled();
  });

  it('accepts today', async () => {
    const res = await add('2026-12-26');
    expect(res.status).toBe(201);
    expect(insert.mock.calls[0][0]).toMatchObject({ symbol: 'AAPL', opened_at: '2026-12-26' });
  });

  describe('when only some exchanges have reached the date', () => {
    const exchange = (zone) => fetchYahooHistory.mockResolvedValue([{ ...spy('2026-12-24', 660), exchangeTimezone: zone }]);

    it('goes by the date at the exchange', async () => {
      exchange('America/New_York');
      const res = await add('2026-12-27');
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Open date cannot be after today at the exchange, 2026-12-26.');
      expect(insert).not.toHaveBeenCalled();

      exchange('Asia/Tokyo');
      expect((await add('2026-12-27')).status).toBe(201);
    });

    it('does not block the holding when the exchange is unknown', async () => {
      fetchYahooHistory.mockRejectedValue(new Error('Yahoo is down'));
      expect((await add('2026-12-27')).status).toBe(201);
    });

    it('asks nobody about a date that is over or has begun everywhere', async () => {
      // At 20:00 UTC on the 26th it is 08:00 on the 26th at UTC-12, the last place on Earth.
      expect((await add('2026-12-26')).status).toBe(201);
      expect(fetchYahooHistory).not.toHaveBeenCalled();
    });
  });
});
