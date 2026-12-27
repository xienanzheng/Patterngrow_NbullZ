import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadModelHistory } from '../utils/computeSignals.js';
import { getHomeStock } from '../utils/homeStocks.js';
import { predictFuturePrices } from '../utils/predictions.js';

// Wednesday noon in New York: the session of the 23rd is still open.
const NOW = new Date('2026-12-23T17:00:00Z');
const BLANK = { price: null, changePercent: null, currency: null, asOf: null, usualMovePercent: null, ranges: null, splits: null };

/** One close for each weekday, the last on 23 December. */
function chart(closes, { currency = 'USD', zone = 'America/New_York', opensUtc = 14.5, splits } = {}) {
  const days = [];
  for (let time = Date.parse('2026-12-23'); days.length < closes.length; time -= 86_400_000) {
    if (![0, 6].includes(new Date(time).getUTCDay())) days.unshift(time / 1000 + opensUtc * 3600);
  }
  return Response.json({ chart: { result: [{
    timestamp: days, meta: { currency, exchangeTimezoneName: zone }, events: { splits }, indicators: { quote: [{ close: closes }] },
  }] } });
}
const wave = (length) => Array.from({ length }, (_, i) => 100 + 5 * Math.sin(i));
/** Closes that start at 100 and change by these percentages, up and down in turn. */
const moving = (sizes) => sizes.reduce((closes, size, i) => [...closes, closes.at(-1) * (1 + (i % 2 ? -size : size) / 100)], [100]);

// Answers are kept for five minutes, so tests use different tickers.
let asked;
const prices = (answer) => {
  asked = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
    const { pathname, searchParams } = new URL(target);
    asked.push([decodeURIComponent(pathname.split('/').at(-1)), searchParams.get('range'), searchParams.get('interval')]);
    return answer();
  });
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
  vi.stubEnv('TWELVE_DATA_API_KEY', '');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('a stock on My page', () => {
  it('has its price, and the forecast\'s range at 5, 20 and 60 days', async () => {
    prices(() => chart([...wave(200), 100, 104]));
    const stock = await getHomeStock('RANGE');
    const { history } = await loadModelHistory('RANGE');
    const range = (days) => {
      const { lower, upper } = predictFuturePrices(history, days, NOW).at(-1);
      return { lower, upper };
    };
    expect(stock).toEqual({
      symbol: 'RANGE', status: 'ok', price: 104, changePercent: 4, currency: 'USD', asOf: '2026-12-23T14:30:00.000Z',
      usualMovePercent: expect.any(Number), ranges: { 5: range(5), 20: range(20), 60: range(60) }, splits: [],
    });
    expect(stock.ranges[5].lower).toBeLessThan(104);
    expect(stock.ranges[60].upper).toBeGreaterThan(stock.ranges[20].upper);
    expect(asked[0]).toEqual(['RANGE', '1y', '1d']);
  });

  it('has a price and no range when its history is too short for one', async () => {
    prices(() => chart(wave(100)));
    expect(await getHomeStock('SHORT')).toMatchObject({ status: 'ok', price: 100 + 5 * Math.sin(99), ranges: null });
  });

  it.each([
    ['PENCE.L', { currency: 'GBp', zone: 'Europe/London', opensUtc: 8 }],
    ['7203.T', { currency: 'JPY', zone: 'Asia/Tokyo', opensUtc: 0 }],
  ])('keeps the unit %s is quoted in', async (symbol, options) => {
    prices(() => chart([...wave(200), 1234.5], options));
    expect(await getHomeStock(symbol)).toMatchObject({ status: 'ok', price: 1234.5, currency: options.currency });
  });

  it('knows the middle size of its last 60 finished days', async () => {
    // Small moves before the 60 days, and a large one in the open session of today: neither counts. Of the 60, half
    // are 1% and half 3%, so other days would give another middle.
    const days = Array.from({ length: 60 }, (_, i) => (i % 2 ? 3 : 1));
    prices(() => chart(moving([0.5, 0.5, 0.5, ...days, 9])));
    const { usualMovePercent, changePercent } = await getHomeStock('USUAL');
    expect(usualMovePercent).toBeCloseTo(2, 10);
    expect(changePercent).toBeCloseTo(-9, 10);
  });

  it('has no usual day before there are 60 changes', async () => {
    // The last close is of the open session, so 62 closes are 60 finished changes.
    prices(() => chart(wave(62)));
    expect((await getHomeStock('SIXTY')).usualMovePercent).toBeGreaterThan(0);
    prices(() => chart(wave(61)));
    expect(await getHomeStock('FEWER')).toMatchObject({ status: 'ok', usualMovePercent: null });
  });

  it('has the splits of its history by the day of the exchange', async () => {
    const split = (time, numerator, denominator) => ({ date: Date.parse(time) / 1000, numerator, denominator });
    // Sydney opens on 10 June when it is still the 9th in UTC.
    const splits = { 1: split('2026-06-09T23:00:00Z', 10, 1), 2: split('2026-09-01T00:00:00Z', 1, 4) };
    prices(() => chart(wave(200), { currency: 'AUD', zone: 'Australia/Sydney', opensUtc: -1, splits }));
    expect((await getHomeStock('SPLIT.AX')).splits).toEqual([{ date: '2026-06-10', ratio: 10 }, { date: '2026-09-01', ratio: 0.25 }]);
  });

  it('does not say that there were no splits when the provider lists none', async () => {
    vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    vi.stubEnv('TWELVE_DATA_API_KEY', 'made-up');
    prices(() => Response.json({ meta: { exchange_timezone: 'America/New_York' }, values: [{ datetime: '2026-12-22', close: '10' }] }));
    expect(await getHomeStock('TWELVE')).toMatchObject({ status: 'ok', price: 10, splits: null });
  });

  it('is kept for five minutes', async () => {
    prices(() => chart(wave(200)));
    const first = await getHomeStock('KEPT');
    vi.setSystemTime(NOW.getTime() + 299_000);
    expect(await getHomeStock('KEPT')).toEqual(first);
    expect(asked).toHaveLength(1);
    vi.setSystemTime(NOW.getTime() + 301_000);
    await getHomeStock('KEPT');
    expect(asked).toHaveLength(2);
  });

  it.each([
    ['nobody knows', 'GONE', () => new Response('', { status: 404 })],
    ['has had no price for a year', 'DELISTED', () => Response.json({ chart: { result: [{ meta: { symbol: 'DELISTED' }, indicators: { quote: [{}] } }] } })],
  ])('is not found when the ticker %s', async (_label, symbol, answer) => {
    prices(answer);
    expect(await getHomeStock(symbol)).toEqual({ symbol, status: 'not_found', ...BLANK });
  });

  it('is not found, without a request, when the text cannot be a ticker', async () => {
    prices(() => chart(wave(200)));
    expect(await getHomeStock('APPLE INC')).toEqual({ symbol: 'APPLE INC', status: 'not_found', ...BLANK });
    expect(asked).toEqual([]);
  });

  it.each([
    ['answers 500', 'DOWNA', () => new Response('private upstream detail', { status: 500 })],
    ['cannot be reached', 'DOWNB', () => { throw new Error('offline'); }],
  ])('is unavailable when the provider %s, and is asked for again at once', async (_label, symbol, answer) => {
    prices(answer);
    expect(await getHomeStock(symbol)).toEqual({ symbol, status: 'unavailable', ...BLANK });
    prices(() => chart(wave(200)));
    expect((await getHomeStock(symbol)).status).toBe('ok');
  });
});
