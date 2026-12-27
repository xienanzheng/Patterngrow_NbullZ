import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { computeSignals } from '../utils/computeSignals.js';
import { dayChange } from '../utils/dayChange.js';
import { fetchQuote, fetchYahooHistory } from '../utils/marketData.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { getWatchlistQuote } from '../utils/watchlistQuotes.js';
import { barSummary, toBars } from '../../frontend/src/utils/chartData.js';

const closes = (values) => values.map((close) => ({ close }));

describe('dayChange', () => {
  it('compares the newest price with the bar directly before it', () => {
    expect(dayChange(closes([100, 110])).changePercent).toBeCloseTo(10);
    // Days that have no price yet are skipped at the end only.
    expect(dayChange(closes([100, 110, null]))).toMatchObject({ latest: { close: 110 }, previous: { close: 100 } });
  });

  it('is not known when that bar has no price, or there is none', () => {
    expect(dayChange(closes([100, null, 121]))).toMatchObject({ latest: { close: 121 }, changePercent: null });
    expect(dayChange(closes([100])).changePercent).toBeNull();
    expect(dayChange(closes([null]))).toEqual({ latest: null, previous: null, changePercent: null });
    expect(dayChange([])).toEqual({ latest: null, previous: null, changePercent: null });
  });
});

describe('the change of the day', () => {
  const DAY = 86_400;
  const NOW = new Date('2026-12-26T18:00:00Z');
  let zone;
  let prices;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
    vi.stubEnv('TWELVE_DATA_API_KEY', '');
    vi.stubEnv('CRON_SECRET', 'secret');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'token');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'chat');
    vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'day-change' } }, error: null });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  /** One bar a day up to the 26th, at 00:00 UTC or 14:30 for an exchange. `prices` are the last closes. */
  const messages = [];
  const serve = (exchangeTimezoneName, last) => {
    zone = exchangeTimezoneName;
    prices = [...Array.from({ length: 200 }, (_, i) => 100 + (i % 5)), ...last];
    messages.length = 0;
    const end = Date.parse('2026-12-26T00:00:00Z') / 1000 + (zone === 'UTC' ? 0 : 14.5 * 3600);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const target = String(url);
      if (target.includes('api.telegram.org')) {
        messages.push(JSON.parse(init.body).text);
        return new Response('{}');
      }
      if (!target.includes('/v8/finance/chart/')) return new Response('{}', { status: 401 });
      const values = target.includes('range=5d') ? prices.slice(-6) : prices;
      return new Response(JSON.stringify({ chart: { result: [{
        meta: { currency: 'USD', exchangeTimezoneName: zone },
        timestamp: values.map((_, i) => end - (values.length - 1 - i) * DAY),
        indicators: { quote: [{ open: values, high: values, low: values, close: values, volume: values }] },
      }] } }));
    });
  };

  const everywhere = async (symbol) => {
    const table = { data: [{ id: 1, symbol }], error: null };
    const query = { then: (resolve) => resolve(table), maybeSingle: async () => ({ data: null, error: null }) };
    for (const method of ['select', 'eq', 'order', 'limit', 'upsert']) query[method] = () => query;
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue(query);
    const dashboard = await computeSignals(symbol);
    const scan = await request(app).get('/api/watchlist/scan').set('Authorization', 'Bearer x');
    await request(app).get('/api/alerts/daily-summary').set('Authorization', 'Bearer secret');
    return {
      heading: dashboard.quote.regularMarketChangePercent,
      quote: (await fetchQuote(symbol)).regularMarketChangePercent,
      watchlist: (await getWatchlistQuote(symbol)).changePercent,
      scan: scan.body.rows[0].changePercent,
      legend: barSummary(toBars(dashboard.history, '1d'), null).changePercent,
      summary: messages[0].split('\n')[2].split('  ').at(-1),
    };
  };

  it('is blank in every place while Yahoo has no price for the day before, as for a coin after midnight', async () => {
    serve('UTC', [100, null, 121]);
    expect(await everywhere('AAA-USD')).toEqual({
      heading: null, quote: null, watchlist: null, scan: null, legend: null, summary: '—',
    });
  });

  it('is the same in every place otherwise', async () => {
    serve('UTC', [100, 110, 121]);
    const { summary, ...numbers } = await everywhere('BBB-USD');
    expect(Object.values(numbers).map((value) => value.toFixed(9))).toEqual(Array(5).fill('10.000000000'));
    expect(summary).toBe('+10.00%');
  });

  it.each(['America/New_York', 'America/Chicago'])('passes over a US market holiday, for which Yahoo has an empty bar (%s)', async (name) => {
    // The 25th is Christmas Day. The 23rd is a normal day whose price is missing.
    serve(name, [90, null, 100, null, 110]);
    const history = await fetchYahooHistory('^VIX', '1y', '1d');
    expect(history.slice(-4).map(({ date, close }) => [date.slice(0, 10), close])).toEqual([
      ['2026-12-22', 90], ['2026-12-23', null], ['2026-12-24', 100], ['2026-12-26', 110],
    ]);
    expect((await fetchQuote('^VIX')).regularMarketChangePercent).toBeCloseTo(10);
  });

  it('keeps the empty bar of that date for a coin and for other exchanges', async () => {
    for (const name of ['UTC', 'Europe/London']) {
      serve(name, [100, null, 110]);
      expect((await fetchYahooHistory('X', '1y', '1d')).at(-2).close).toBeNull();
    }
  });
});
