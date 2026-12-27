import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

const DAY = 86_400_000;
const bar = (date, open, close = open) => ({
  date: `${date}T14:30:00.000Z`,
  open,
  high: Math.max(open, close),
  low: Math.min(open, close),
  close,
  volume: 1_000_000,
  exchangeTimezone: 'America/New_York',
  datePrecision: 'timestamp',
});
const dates = (from, to) => Array.from(
  { length: (Date.parse(to) - Date.parse(from)) / DAY + 1 },
  (_, i) => new Date(Date.parse(from) + i * DAY).toISOString().slice(0, 10),
);

let histories;
const fetchYahooHistory = vi.fn(async (symbol) => histories[symbol] ?? []);
vi.mock('../utils/marketData.js', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchYahooHistory: (...args) => fetchYahooHistory(...args),
}));

const app = (await import('../index.js')).default;
const { SymbolNotFoundError } = await import('../utils/marketData.js');
// The route allows 10 runs a minute per address, so each run comes from its own.
let caller = 0;
const run = (body) => request(app).post('/api/backtests/run').set('X-Forwarded-For', `10.0.0.${(caller += 1)}`).send({
  symbol: 'AAPL', benchmark: 'SPY', strategy: 'sma', initialCapital: 10_000, ...body,
});

beforeEach(() => {
  fetchYahooHistory.mockClear();
  histories = {
    AAPL: dates('2025-01-01', '2025-02-19').map((d) => bar(d, 100)),
    SPY: dates('2025-01-01', '2025-02-19').map((d, i) => bar(d, 100 + i)),
  };
});

describe('POST /api/backtests/run', () => {
  it('returns a true buy-and-hold benchmark rather than an SMA strategy', async () => {
    const res = await run();
    expect(res.status).toBe(200);
    // A monotonically rising series never crosses upward through its SMA, so
    // the previous SMA-strategy benchmark returned 0%. Buy-and-hold captures it.
    expect(res.body.benchmark.metrics.totalReturn).toBeGreaterThan(40);
    expect(res.body.benchmark.trades).toHaveLength(1);
    expect(res.body.benchmark.trades[0].type).toBe('BUY');
  });

  it('tells an unknown ticker from a silent provider, and passes on no provider text', async () => {
    fetchYahooHistory.mockRejectedValueOnce(new SymbolNotFoundError('ZZZZQ'));
    const unknown = await run({ symbol: 'ZZZZQ' });
    expect([unknown.status, unknown.body.code]).toEqual([404, 'SYMBOL_NOT_FOUND']);
    fetchYahooHistory.mockRejectedValueOnce(new Error('Market data request failed (HTTP 500).'));
    const silent = await run();
    expect(silent.status).toBe(503);
    expect(silent.body).toEqual({ code: 'PROVIDER_UNAVAILABLE', error: 'Prices are unavailable. Please try again shortly.' });
  });

  it('does not report a fake flat benchmark when benchmark data is missing', async () => {
    const res = await run({ benchmark: 'QQQ' });
    expect(res.status).toBe(422);
    expect(res.body.error).toContain('benchmark QQQ');
  });

  it('starts the benchmark on the first day the stock has a price (BT-E1)', async () => {
    // SPY doubles before the stock lists on 11 January, then goes from 200 to 220.
    // Bought at 200 x 1.0005 with a 0.1% fee: 10000 x 0.999 / 200.1 x 220 = 10983.51, so +9.84%.
    histories.SPY = [
      ...dates('2025-01-01', '2025-01-10').map((d) => bar(d, 100)),
      ...dates('2025-01-11', '2025-01-20').map((d, i) => bar(d, i === 9 ? 220 : 200)),
      bar('2025-01-21', 500),
    ];
    histories.AAPL = dates('2025-01-11', '2025-01-20').map((d) => bar(d, 50));
    const { body } = await run();
    expect(body).toMatchObject({ from: '2025-01-11', to: '2025-01-20' });
    for (const side of [body.target, body.benchmark]) {
      expect(side.equity.map((r) => r.date.slice(0, 10))).toEqual(dates('2025-01-11', '2025-01-20'));
    }
    expect(body.benchmark.metrics.totalReturn).toBeCloseTo(9.84, 2);
  });

  it('also waits for a benchmark that is younger than the stock', async () => {
    histories.SPY = dates('2025-02-01', '2025-02-19').map((d) => bar(d, 100));
    const { body } = await run();
    expect(body).toMatchObject({ from: '2025-02-01', to: '2025-02-19' });
    expect(body.target.equity).toHaveLength(19);
  });

  it('dates every row by the exchange, whose day can start on the UTC day before (FC-P5)', async () => {
    // Sydney opens at 10:00, which is 23:00 UTC of the day before in summer.
    const sydney = (date) => ({ ...bar(date, 40), date: new Date(Date.parse(date) - 3_600_000).toISOString(), exchangeTimezone: 'Australia/Sydney' });
    histories['BHP.AX'] = dates('2025-01-01', '2025-02-19').map(sydney);
    const { body } = await run({ symbol: 'BHP.AX', period: '1mo' });
    expect(body).toMatchObject({ from: '2025-01-19', to: '2025-02-19' });
    expect(body.target.equity.map((row) => row.date)).toEqual(dates('2025-01-19', '2025-02-19'));
    expect(body.benchmark.equity.map((row) => row.date)).toEqual(dates('2025-01-19', '2025-02-19'));
    expect(body.benchmark.trades[0].date).toBe('2025-01-19');
  });

  it('says so when the two never traded on the same day', async () => {
    histories.SPY = dates('2024-01-01', '2024-02-19').map((d) => bar(d, 100));
    const res = await run();
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/no dates in common/i);
  });

  it('settles the indicators on the longer range and trades only in the chosen period (BT-E7)', async () => {
    // Two years at 100 with two closes at 110. Each is over its 20-day average of
    // (19 x 100 + 110) / 20 = 100.5, a strong buy at the next open. June 2023 is before the
    // period. 1 January 2024 is its second day, when a 20-day average exists only because
    // the earlier bars were loaded.
    histories.AAPL = dates('2022-12-31', '2024-12-31')
      .map((d) => bar(d, 100, ['2023-06-01', '2024-01-01'].includes(d) ? 110 : 100));
    histories.SPY = dates('2022-12-31', '2024-12-31').map((d) => bar(d, 100));
    const { body } = await run({ period: '1y' });
    expect(fetchYahooHistory.mock.calls).toEqual([['AAPL', '2y', '1d'], ['SPY', '2y', '1d']]);
    expect(body).toMatchObject({ from: '2023-12-31', to: '2024-12-31' });
    expect(body.target.equity[0].date.slice(0, 10)).toBe('2023-12-31');
    expect(body.target.trades[0]).toMatchObject({ type: 'BUY', date: '2024-01-02' });
  });

  it('acts at the first open on the signal of the bar before the period', async () => {
    // 30 December closes at 110 (average 100.5): strong buy, so the period starts with a purchase.
    histories.AAPL = dates('2022-12-31', '2024-12-31').map((d) => bar(d, 100, d === '2023-12-30' ? 110 : 100));
    histories.SPY = dates('2022-12-31', '2024-12-31').map((d) => bar(d, 100));
    const { body } = await run({ period: '1y' });
    expect(body.target.trades[0]).toMatchObject({ type: 'BUY', date: '2023-12-31' });
  });

  it.each([
    ['1mo', '3mo'], ['3mo', '6mo'], ['6mo', '1y'], ['2y', '5y'], ['5y', '10y'],
    // Yahoo answers `max` with monthly bars even when daily ones are asked for.
    ['10y', '11y'], ['max', '100y'],
  ])('loads %s with the range %s', async (period, range) => {
    expect((await run({ period })).status).toBe(200);
    expect(fetchYahooHistory).toHaveBeenCalledWith('AAPL', range, '1d');
  });

  it('rejects an unknown period', async () => {
    const res = await run({ period: '7w' });
    expect(res.status).toBe(400);
    expect(fetchYahooHistory).not.toHaveBeenCalled();
  });

  it('is not moved by a row without a price (BT-E4)', async () => {
    const wave = dates('2025-01-01', '2025-04-10').map((d, i) => bar(d, 100 + 10 * Math.sin(i / 5)));
    histories.AAPL = wave;
    histories.SPY = dates('2025-01-01', '2025-04-10').map((d) => bar(d, 100));
    const clean = (await run({ stopLossPct: 5, takeProfitPct: 10 })).body;
    histories.AAPL = [...wave.slice(0, 60), { ...bar('2025-03-01', 1), close: null }, ...wave.slice(60), { ...bar('2025-04-11', 1), close: null }];
    expect((await run({ stopLossPct: 5, takeProfitPct: 10 })).body).toEqual(clean);
    expect(clean.target.trades.length).toBeGreaterThan(0);
  });

  it('counts the starting capital in the drawdown', async () => {
    // SPY opens at 100, closes at 80 and stays there. Bought at 100.05 with a 0.1% fee:
    // 9990 / 100.05 x 80 = 7988.01, which is 20.12% under the 10000 it started with.
    histories.SPY = dates('2025-01-01', '2025-02-19').map((d, i) => bar(d, i === 0 ? 100 : 80, 80));
    const { body } = await run();
    expect(body.benchmark.metrics.maxDrawdown).toBeCloseTo(-20.12, 2);
  });

  it('says what the result belongs to and how positions are sized', async () => {
    const { body } = await run({ symbol: 'aapl', strategy: 'macd', period: '6mo' });
    expect(body).toMatchObject({ symbol: 'AAPL', benchmarkSymbol: 'SPY', strategy: 'macd', period: '6mo' });
    expect(body.sizing).toMatch(/100%, 50% or 25%/);
  });
});
