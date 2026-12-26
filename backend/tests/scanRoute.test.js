import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

vi.mock('../utils/marketData.js', async (importOriginal) => {
  const mod = await importOriginal();
  return {
    ...mod,
    fetchYahooHistory: vi.fn(async (symbol) => Array.from({ length: 150 }, (_, i) => ({
      date: new Date(Date.UTC(2024, 0, 1 + i)).toISOString(),
      close: symbol === 'UPUP' ? 100 + i : 200 - i,
      high: 201, low: 99, open: 150,
      volume: 1_000_000,
      source: 'yahoo',
    }))),
  };
});

const app = (await import('../index.js')).default;
const { computeSignals } = await import('../utils/computeSignals.js');
const { fetchYahooHistory, SymbolNotFoundError } = await import('../utils/marketData.js');
const { supabaseAdmin } = await import('../utils/supabaseClient.js');

/** The saved rows of a user, in the order the database gives them. */
const savedRows = (symbols) => {
  const query = { then: (resolve) => resolve({ data: symbols.map((symbol) => ({ symbol })), error: null }) };
  query.select = vi.fn(() => query);
  query.eq = vi.fn(() => query);
  query.order = vi.fn(() => query);
  return query;
};

describe('GET /api/watchlist/scan', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    fetchYahooHistory.mockClear();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network in tests'));
  });

  it('401 without token', async () => {
    const res = await request(app).get('/api/watchlist/scan');
    expect(res.status).toBe(401);
  });

  it('returns ranked conviction rows for the user watchlist', async () => {
    vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({
      data: { user: { id: 'user-1' } },
      error: null,
    });
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue(savedRows(['UPUP', 'DOWN']));
    const res = await request(app)
      .get('/api/watchlist/scan')
      .set('Authorization', 'Bearer fake');
    expect(res.status).toBe(200);
    expect(res.body.rows).toHaveLength(2);
    // Ranked: uptrending symbol scores above downtrending one.
    expect(res.body.rows[0].symbol).toBe('UPUP');
    expect(res.body.rows[0].conviction.score).toBeGreaterThan(res.body.rows[1].conviction.score);

    // The same stock has the same score on the dashboard, whatever its chart shows.
    expect(fetchYahooHistory.mock.calls).toEqual([['UPUP', '1y', '1d'], ['DOWN', '1y', '1d']]);
    const dashboard = await computeSignals('DOWN', { range: '3mo', interval: '1d' });
    expect(res.body.rows[1].conviction).toMatchObject({ score: dashboard.conviction.score, label: dashboard.conviction.label });
    // Accuracy means little without the share of days the price rose anyway.
    const { probUp, accuracy, baselineUpShare } = dashboard.directional;
    expect(res.body.rows[1]).toMatchObject({ probUp, accuracy, baselineUpShare });
    // The range is the dashboard's, and its ends are also given in percent from the last price.
    const { value, lower, upper } = dashboard.forecast.at(-1);
    const { forecastRange } = res.body.rows[1];
    expect(forecastRange).toEqual({ days: 60, lower, upper, lowerPercent: expect.any(Number), upperPercent: expect.any(Number) });
    expect(forecastRange.lowerPercent).toBeCloseTo((100 * lower) / value - 100, 9);
    expect(forecastRange.upperPercent).toBeCloseTo((100 * upper) / value - 100, 9);
    expect(forecastRange.lowerPercent).toBeLessThan(0);
    expect(forecastRange.upperPercent).toBeGreaterThan(0);
  });

  // Scans are limited per user, so each test signs in as someone else.
  let saved;
  const scan = async (userId, symbols) => {
    vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({ data: { user: { id: userId } }, error: null });
    saved = savedRows(symbols);
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue(saved);
    const res = await request(app).get('/api/watchlist/scan').set('Authorization', 'Bearer fake');
    expect(res.status).toBe(200);
    return res.body;
  };
  const bars = (length) => Array.from({ length }, (_, i) => ({
    date: new Date(Date.UTC(2024, 0, 1 + i)).toISOString(), open: 100 + i, close: 100 + i, high: 101 + i, low: 99 + i, volume: 1000, source: 'yahoo',
  }));

  it('names unknown tickers apart from ones that failed for another reason', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchYahooHistory.mockImplementation(async (symbol) => {
      if (symbol === 'ZZZZQ') throw new SymbolNotFoundError(symbol);
      if (symbol === 'DOWN') throw new Error('timed out');
      return bars(120);
    });
    const body = await scan('user-2', ['AAPL', 'ZZZZQ', 'DOWN']);
    expect(body.rows.map((row) => row.symbol)).toEqual(['AAPL']);
    expect(body.notFound).toEqual(['ZZZZQ']);
    expect(body.skipped).toBe(1);
  });

  it('covers 60 symbols, six requests at a time', async () => {
    let active = 0;
    let most = 0;
    fetchYahooHistory.mockImplementation(async () => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((resolve) => { setTimeout(resolve, 1); });
      active -= 1;
      return bars(40);
    });
    const body = await scan('user-3', Array.from({ length: 65 }, (_, i) => `SYM${i}`));
    // All score the same, so they keep their order: the first 60 of the 65.
    expect(body.rows.map((row) => row.symbol)).toEqual(Array.from({ length: 60 }, (_, i) => `SYM${i}`));
    expect(body.omitted).toBe(5);
    expect(saved.order.mock.calls).toEqual([['inserted_at', { ascending: false }], ['id']]);
    expect(most).toBe(6);
  });

  it('marks a new listing instead of scoring it neutral', async () => {
    fetchYahooHistory.mockImplementation(async (symbol) => bars(symbol === 'NEWCO' ? 20 : 120));
    const { rows } = await scan('user-4', ['NEWCO', 'AAPL']);
    expect(rows.map((row) => [row.symbol, row.conviction.insufficientData])).toEqual([['AAPL', false], ['NEWCO', true]]);
    // A score needs 34 days and a forecast 126, so with 120 there is a score and no range.
    expect(rows.map((row) => row.forecastRange)).toEqual([null, null]);
  });

  it('answers the full shape for an empty watchlist', async () => {
    expect(await scan('user-5', [])).toMatchObject({ rows: [], notFound: [], skipped: 0, omitted: 0 });
  });
});
