import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchFundamentals, fetchPolygonDetails, fetchQuote, fetchYahooHistory, fetchYahooProfile,
  normalizeSymbol, SymbolNotFoundError,
} from '../utils/marketData.js';

const chartPayload = {
  chart: {
    result: [{
      timestamp: [1_700_000_000, 1_700_086_400],
      indicators: {
        quote: [{
          open: [99, 101],
          high: [103, 106],
          low: [97, 100],
          close: [100, 102],
          volume: [1_000, 2_000],
        }],
      },
    }],
  },
};

function unauthorizedResponse(description) {
  return new Response(JSON.stringify({
    finance: { result: null, error: { code: 'Unauthorized', description } },
  }), { status: 401, statusText: 'Unauthorized' });
}

function mockUnauthorizedThenChart(description) {
  return vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(unauthorizedResponse(description))
    .mockResolvedValueOnce(new Response(JSON.stringify(chartPayload), { status: 200 }));
}

describe('normalizeSymbol', () => {
  it.each([
    [' brk.b ', 'BRK-B'],
    ['BF.A', 'BF-A'],
    ['BRK-B', 'BRK-B'],
    ['aapl', 'AAPL'],
    ['RY.TO', 'RY.TO'],
    ['^GSPC', '^GSPC'],
    ['BTC-USD', 'BTC-USD'],
    ['VOD.L', 'VOD.L'],
    ['ABCDEF.B', 'ABCDEF.B'], // six letters is not a US share class
    ['0700.B', '0700.B'],
    ['BRK.C', 'BRK.C'],
  ])('maps %j to %s', (raw, expected) => {
    expect(normalizeSymbol(raw)).toBe(expected);
  });
});

describe('market data fallbacks', () => {
  beforeEach(() => {
    vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
    vi.stubEnv('TWELVE_DATA_API_KEY', '');
    vi.stubEnv('SEC_CONTACT', '');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-31T12:34:56.000Z'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('falls back from the unauthorized Yahoo quote endpoint to Yahoo chart history', async () => {
    const fetchMock = mockUnauthorizedThenChart('User is unable to access this feature');

    await expect(fetchQuote('AAPL')).resolves.toMatchObject({
      symbol: 'AAPL',
      regularMarketPrice: 102,
      regularMarketPreviousClose: 100,
      regularMarketChangePercent: 2,
      source: 'yahoo',
      asOf: '2023-11-15T22:13:20.000Z',
      currency: null,
      partial: true,
    });
    expect(fetchMock.mock.calls[1][0].toString()).toContain('/v8/finance/chart/AAPL');
  });

  it('returns chart-derived partial fundamentals when quoteSummary is unauthorized', async () => {
    mockUnauthorizedThenChart('Invalid Crumb');

    await expect(fetchFundamentals('AAPL')).resolves.toMatchObject({
      partial: true,
      dataSource: 'yahoo',
      volume: 2_000,
      fiftyTwoWeekHigh: null,
      fiftyTwoWeekLow: null,
      observedRangeHigh: 106,
      observedRangeLow: 97,
      quarterlyResults: [],
      currency: null,
    });
  });

  it('only labels observed highs and lows as 52-week metrics when a full year is covered', async () => {
    const payload = structuredClone(chartPayload);
    const now = Date.now() / 1000;
    payload.chart.result[0].timestamp = Array.from({ length: 365 }, (_, index) => now - (364 - index) * 86_400);
    payload.chart.result[0].indicators.quote[0] = {
      close: Array(365).fill(100), high: Array(365).fill(103), low: Array(365).fill(97),
    };
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(unauthorizedResponse('Unavailable'))
      .mockResolvedValueOnce(new Response(JSON.stringify(payload)));

    await expect(fetchFundamentals('TEST')).resolves.toMatchObject({ fiftyTwoWeekHigh: 103, fiftyTwoWeekLow: 97, partial: true });
  });

  it('carries known chart currency into partial quotes and fundamentals', async () => {
    const payload = structuredClone(chartPayload);
    payload.chart.result[0].meta = { currency: 'GBP', exchangeTimezoneName: 'Europe/London' };
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(unauthorizedResponse('Invalid Crumb'))
      .mockResolvedValueOnce(new Response(JSON.stringify(payload)))
      .mockResolvedValueOnce(unauthorizedResponse('Invalid Crumb'))
      .mockResolvedValueOnce(new Response(JSON.stringify(payload)));

    await expect(fetchQuote('TEST.L')).resolves.toMatchObject({ currency: 'GBP', exchangeTimezoneName: 'Europe/London' });
    await expect(fetchFundamentals('TEST.L')).resolves.toMatchObject({ currency: 'GBP', dataSource: 'yahoo' });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  describe('average volume (MR-5)', () => {
    // Yahoo refuses its quote and company endpoints, so both figures come from this many daily bars.
    const answer = (volumes) => {
      const payload = { chart: { result: [{
        timestamp: volumes.map((_, i) => 1_700_000_000 + i * 86_400),
        indicators: { quote: [{ close: volumes.map(() => 100), volume: volumes }] },
      }] } };
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => (new URL(url).pathname.startsWith('/v8/')
        ? new Response(JSON.stringify(payload)) : unauthorizedResponse('Unavailable')));
    };
    const FULL_DAY = 50_000_000;
    const full = (days) => Array(days).fill(FULL_DAY);

    it('leaves out the latest day, which may still be trading', async () => {
      // 2.5 million so far today. Counting it would give (9 x 50 + 2.5) / 10 = 45.25 and (29 x 50 + 2.5) / 30 = 48.42 million.
      answer([...full(30), 2_500_000]);
      expect((await fetchQuote('AAPL')).averageDailyVolume10Day).toBe(FULL_DAY);
      expect(await fetchFundamentals('AAPL')).toMatchObject({ averageVolume: FULL_DAY, averageVolumeWindow: '30 sessions' });
    });

    it('covers exactly the days it names', async () => {
      // The 10 days before the latest are 10 x 100; the 30 before it are 20 x 400 and those 10: (8000 + 1000) / 30 = 300.
      answer([9_999, ...Array(20).fill(400), ...Array(10).fill(100), 7]);
      expect((await fetchQuote('AAPL')).averageDailyVolume10Day).toBe(100);
      expect((await fetchFundamentals('AAPL')).averageVolume).toBe(300);
    });

    it.each([
      ['a listing too new for it', full(10)],
      ['a day without a volume', [...full(28), null, FULL_DAY, FULL_DAY]],
    ])('is blank for %s', async (_label, volumes) => {
      answer(volumes);
      expect((await fetchQuote('AAPL')).averageDailyVolume10Day).toBeNull();
      expect(await fetchFundamentals('AAPL')).toMatchObject({ averageVolume: null, averageVolumeWindow: null });
    });
  });

  describe('currency of company accounts (MR-6)', () => {
    const company = async (price, financialData) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ quoteSummary: { result: [{
        price, financialData, summaryDetail: { averageVolume: { raw: 5_000 } },
      }] } })));
      return fetchFundamentals('TEST');
    };

    it('is the reporting currency, not the currency of the share price', async () => {
      // A Taiwanese company whose US shares trade in dollars reports in Taiwan dollars.
      await expect(company({ currency: 'USD', marketCap: { raw: 9e11 } }, { totalRevenue: { raw: 2.894e12 }, financialCurrency: 'TWD' }))
        .resolves.toMatchObject({ currency: 'USD', marketCapCurrency: 'USD', financialCurrency: 'TWD', averageVolumeWindow: '3 months' });
    });

    it.each([['GBp', 'GBP'], ['ZAc', 'ZAR'], ['ILA', 'ILS']])('gives market cap in whole units when the price is in %s', async (quoted, major) => {
      await expect(company({ currency: quoted, marketCap: { raw: 1.7e11 } }, {}))
        .resolves.toMatchObject({ currency: quoted, marketCapCurrency: major, financialCurrency: null });
    });

    it('is unknown when no accounts were found', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(unauthorizedResponse('Unavailable'))
        .mockResolvedValueOnce(new Response(JSON.stringify(chartPayload)));
      await expect(fetchFundamentals('TEST')).resolves.toMatchObject({ financialCurrency: null, marketCapCurrency: null });
    });
  });

  it('does not bridge missing closes when calculating a fallback daily change', async () => {
    const payload = structuredClone(chartPayload);
    payload.chart.result[0].timestamp.push(1_700_172_800);
    payload.chart.result[0].indicators.quote[0].close = [100, null, 104];
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(unauthorizedResponse('Unavailable'))
      .mockResolvedValueOnce(new Response(JSON.stringify(payload)));

    await expect(fetchQuote('AAPL')).resolves.toMatchObject({
      regularMarketPrice: 104, regularMarketPreviousClose: null, regularMarketChangePercent: null,
    });
  });

  it('normalizes Yahoo data and discards invalid timestamps without discarding valid rows', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      chart: { result: [{
        timestamp: [null, 'not-a-date', 1e25, 0, 1_700_000_000],
        indicators: { quote: [{ close: [1, 2, 3, '100', '102'], volume: [1, 2, 3, '', null] }] },
      }] },
    })));

    const history = await fetchYahooHistory('AAPL');
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ date: '1970-01-01T00:00:00.000Z', close: 100, volume: null });
    expect(history[1]).toMatchObject({ close: 102, volume: null });
  });

  it('lists the splits Yahoo reports with a history, and none when it reports none', async () => {
    const payload = structuredClone(chartPayload);
    payload.chart.result[0].events = { splits: { 1_700_055_000: { date: 1_700_055_000, numerator: 4, denominator: 1, splitRatio: '4:1' } } };
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(payload)))
      .mockResolvedValueOnce(new Response(JSON.stringify(chartPayload)));

    expect((await fetchYahooHistory('AAPL')).splits).toEqual([{ date: '2023-11-15T13:30:00.000Z', ratio: 4 }]);
    expect((await fetchYahooHistory('AAPL')).splits).toEqual([]);
  });

  it('carries the name of the company, and says when a period has no prices', async () => {
    const payload = structuredClone(chartPayload);
    payload.chart.result[0].meta = { symbol: 'AAPL', longName: 'Apple Inc.', shortName: 'Apple' };
    // As Yahoo answers for the last day of an index that has not opened: no bars and no error.
    const empty = { chart: { result: [{ meta: { symbol: '^VIX' }, indicators: { quote: [{}] } }], error: null } };
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(payload)))
      .mockResolvedValueOnce(new Response(JSON.stringify(empty)));
    expect((await fetchYahooHistory('AAPL')).name).toBe('Apple Inc.');
    await expect(fetchYahooHistory('^VIX', '1d', '5m')).rejects.toMatchObject({
      status: 404, code: 'NO_PRICES', message: 'There are no prices for ^VIX in this period. Try a longer one.',
    });
  });

  it('leaves out the bar Yahoo adds at the close of a half day, unless it is the closing auction', async () => {
    const close = Date.parse('2026-12-24T18:00:00Z') / 1000; // 13:00 in New York
    const day = (volume) => new Response(JSON.stringify({ chart: { result: [{
      timestamp: [close - 600, close - 300, close],
      meta: { symbol: 'AAPL', tradingPeriods: [[{ start: close - 12_600, end: close }]] },
      indicators: { quote: [{ close: [345.5, 345.7, 345.2], volume: [1000, 1000, volume] }] },
    }] } }));
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(day(0)).mockResolvedValueOnce(day(27_056));
    expect((await fetchYahooHistory('AAPL', '1d', '5m')).map((bar) => bar.close)).toEqual([345.5, 345.7]);
    expect((await fetchYahooHistory('AAPL', '1d', '5m')).map((bar) => bar.close)).toEqual([345.5, 345.7, 345.2]);
  });

  it('leaves out a split without a usable ratio', async () => {
    const payload = structuredClone(chartPayload);
    payload.chart.result[0].events = { splits: { 1: { date: 1_700_055_000, numerator: 0, denominator: 0 }, 2: { date: 1_700_055_000 } } };
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(payload)));
    expect((await fetchYahooHistory('AAPL')).splits).toEqual([]);
  });

  it('does not claim to know the splits of a Twelve Data history', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(twelveResponse());
    expect((await fetchYahooHistory('AAPL')).splits).toBeUndefined();
  });

  it('tags successful Yahoo quotes with provider time instead of request time', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      quoteResponse: { result: [{ symbol: 'AAPL', regularMarketPrice: 102, regularMarketTime: 1_700_000_000, currency: 'USD' }] },
    })));

    await expect(fetchQuote('AAPL')).resolves.toMatchObject({
      source: 'yahoo', asOf: '2023-11-14T22:13:20.000Z', currency: 'USD', partial: false,
    });
  });

  it('reaches the documented Twelve Data fallback directly after a Yahoo network failure', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('network disconnected'))
      .mockResolvedValueOnce(twelveResponse());

    await expect(fetchYahooHistory('AAPL')).resolves.toMatchObject([{ source: 'twelvedata', close: 102, currency: 'USD' }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0].hostname).toBe('api.twelvedata.com');
  });

  it('uses Twelve Data first when selected and falls back to Yahoo after failure', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'error', message: 'Quota exceeded' })))
      .mockResolvedValueOnce(new Response(JSON.stringify(chartPayload)));

    const history = await fetchYahooHistory('AAPL');
    expect(fetchMock.mock.calls[0][0].hostname).toBe('api.twelvedata.com');
    expect(history).toHaveLength(2);
    expect(history.every((row) => row.source === 'yahoo')).toBe(true);
  });

  const chartNotFound = () => new Response(JSON.stringify({
    chart: { result: null, error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } },
  }), { status: 404 });

  it.each([
    ['no fallback is configured', 'yahoo', '', [chartNotFound]],
    ['the fallback has no data', 'yahoo', 'test-key', [chartNotFound, () => new Response(JSON.stringify({ status: 'error', code: 404 }))]],
    ['the fallback is asked first', 'twelvedata', 'test-key', [() => new Response(JSON.stringify({ status: 'error', code: 404 })), chartNotFound]],
  ])('reports an unknown ticker when Yahoo answers 404 and %s', async (_label, primary, key, responses) => {
    vi.stubEnv('MARKET_DATA_PROVIDER', primary);
    vi.stubEnv('TWELVE_DATA_API_KEY', key);
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    responses.forEach((response) => fetchMock.mockImplementationOnce(async () => response()));

    const error = await fetchYahooHistory('ZZZZQ').catch((caught) => caught);
    expect(error).toBeInstanceOf(SymbolNotFoundError);
    expect(error).toMatchObject({
      status: 404, code: 'SYMBOL_NOT_FOUND',
      message: 'No stock found for "ZZZZQ". Check the ticker or search by company name.',
    });
    expect(fetchMock).toHaveBeenCalledTimes(responses.length);
  });

  it('uses the fallback history when only Yahoo does not know the ticker', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(chartNotFound()).mockResolvedValueOnce(twelveResponse());
    await expect(fetchYahooHistory('AAPL')).resolves.toMatchObject([{ source: 'twelvedata' }]);
  });

  it.each([
    ['a 500', () => Promise.resolve(new Response('upstream detail', { status: 500 }))],
    ['a 429', () => Promise.resolve(new Response('Too Many Requests', { status: 429 }))],
    ['a timeout', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
    ['a dropped connection', () => Promise.reject(new Error('socket hang up'))],
  ])('does not call a ticker unknown after %s', async (_label, answer) => {
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(answer);
    const error = await fetchYahooHistory('AAPL').catch((caught) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(SymbolNotFoundError);
    expect(error.code).toBeUndefined();
    // Routes read error.status, so a provider's own status must never sit there.
    expect(error.status).toBeUndefined();
  });

  it('asks each provider for a share class in the notation it understands', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
    vi.stubEnv('POLYGON_API_KEY', 'test-key');
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(chartNotFound())
      .mockResolvedValueOnce(twelveResponse())
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: { name: 'Berkshire Hathaway Inc.' } })));

    await fetchYahooHistory('BRK.B');
    await fetchPolygonDetails('BRK-B');
    expect(fetchMock.mock.calls[0][0].pathname).toBe('/v8/finance/chart/BRK-B');
    expect(fetchMock.mock.calls[1][0].searchParams.get('symbol')).toBe('BRK.B');
    expect(fetchMock.mock.calls[2][0].pathname).toBe('/v3/reference/tickers/BRK.B');
  });

  it('uses Yahoo when Twelve Data is selected without a configured API key', async () => {
    vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(chartPayload)));

    await expect(fetchYahooHistory('AAPL')).resolves.toMatchObject([{ source: 'yahoo' }, { source: 'yahoo' }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['1mo', '1d', '1day', 32, '2026-02-28'],
    // Ten calendar days: 10 x 288 bars of 5 minutes or 10 x 96 of 15, plus one.
    ['1d', '5m', '5min', 2881, '2026-03-21T12:34:56'],
    ['5d', '15m', '15min', 961, '2026-03-21T12:34:56'],
    ['5d', '1d', '1day', 11, '2026-03-21'],
    ['5y', '1wk', '1week', 262, '2021-03-31'],
    ['1y', '1mo', '1month', 15, '2025-03-31'],
    ['1y', '5m', '5min', 5000, '2025-03-31T12:34:56'],
    ['ytd', '1d', '1day', 91, '2026-01-01'],
    ['max', '1mo', '1month', 5000, null],
  ])('sizes and bounds %s / %s by its actual interval', async (range, interval, providerInterval, outputsize, startDate) => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    const intraday = ['5m', '15m'].includes(interval);
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(twelveResponse({
      values: [{ datetime: intraday ? '2026-03-31 12:30:00' : '2026-03-31', close: '102' }],
    }));

    await fetchYahooHistory('AAPL', range, interval);
    const params = fetchMock.mock.calls[0][0].searchParams;
    expect(params.get('interval')).toBe(providerInterval);
    expect(params.get('outputsize')).toBe(String(outputsize));
    expect(params.get('start_date')).toBe(startDate);
    expect(params.get('timezone')).toBe('UTC');
    expect(params.get('order')).toBe('asc');
  });

  describe('one bar for each session, week and month (MR-4)', () => {
    const load = async (interval, zone, rows) => {
      const column = (index) => rows.map((row) => row[index]);
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ chart: { result: [{
        timestamp: rows.map(([time]) => Date.parse(time) / 1000),
        meta: { currency: 'USD', exchangeTimezoneName: zone },
        indicators: { quote: [{ open: column(1), high: column(2), low: column(3), close: column(4), volume: column(5) }] },
      }] } })));
      return (await fetchYahooHistory('TEST', '5y', interval))
        .map(({ date, open, high, low, close, volume }) => [date.slice(0, 10), open, high, low, close, volume]);
    };
    const NY = 'America/New_York';

    it('adds a session still in progress to its week', async () => {
      // The week so far ran from 100 to 105 within 95 to 110. Today opened at 106 and is at 111 within 104 to 112.
      // Together: open 100, high 112, low 95, last 111, volume 1000 + 200.
      expect(await load('1wk', NY, [
        ['2026-12-14T05:00:00Z', 98, 101, 97, 99, 5000],
        ['2026-12-21T05:00:00Z', 100, 110, 95, 105, 1000],
        ['2026-12-24T16:00:00Z', 106, 112, 104, 111, 200],
      ])).toEqual([
        ['2026-12-14', 98, 101, 97, 99, 5000],
        ['2026-12-21', 100, 112, 95, 111, 1200],
      ]);
    });

    it('does not count a finished session twice', async () => {
      // After the close Yahoo's week already holds Thursday: same last price, wider range. Its 200 shares are in the 1000.
      expect(await load('1wk', NY, [
        ['2026-12-21T05:00:00Z', 100, 112, 95, 111, 1000],
        ['2026-12-24T18:00:00Z', 106, 112, 104, 111, 200],
      ])).toEqual([['2026-12-21', 100, 112, 95, 111, 1000]]);
    });

    it('uses the calendar of the exchange, also across a new year', async () => {
      // Monday 28 December in Tokyo starts at 15:00 UTC on Sunday. Friday 1 January is still that week, but a new month.
      const rows = [
        ['2026-12-27T15:00:00Z', 100, 110, 95, 105, 1000],
        ['2027-01-01T01:00:00Z', 106, 107, 90, 91, 50],
      ];
      // Low 90 is the lower of 95 and 90; the high stays 110.
      expect(await load('1wk', 'Asia/Tokyo', rows)).toEqual([['2026-12-27', 100, 110, 90, 91, 1050]]);
      expect(await load('1mo', 'Asia/Tokyo', rows)).toHaveLength(2);
    });

    it('merges a month', async () => {
      expect(await load('1mo', NY, [
        ['2026-11-01T04:00:00Z', 90, 99, 89, 98, 9000],
        ['2026-12-01T05:00:00Z', 100, 110, 95, 105, 4000],
        ['2026-12-24T16:00:00Z', 106, 109, 94, 96, 300],
      ])).toEqual([
        ['2026-11-01', 90, 99, 89, 98, 9000],
        ['2026-12-01', 100, 110, 94, 96, 4300],
      ]);
    });

    it('leaves unknown what one of the two rows does not say', async () => {
      expect(await load('1wk', NY, [
        ['2026-12-21T05:00:00Z', 100, 110, 95, 105, 1000],
        ['2026-12-24T16:00:00Z', 106, null, 104, 111, null],
      ])).toEqual([['2026-12-21', 100, null, 95, 111, null]]);
    });

    it('ignores an extra row without a price', async () => {
      expect(await load('1wk', NY, [
        ['2026-12-21T05:00:00Z', 100, 110, 95, 105, 1000],
        ['2026-12-24T16:00:00Z', null, null, null, null, 0],
      ])).toEqual([['2026-12-21', 100, 110, 95, 105, 1000]]);
    });

    it('keeps the later of two rows for one day, and the earlier one when the later has no price', async () => {
      const day = [
        ['2026-12-23T14:30:00Z', 98, 101, 97, 100, 900],
        ['2026-12-24T14:30:00Z', 100, 110, 95, 105, 1000],
      ];
      const later = (close) => ['2026-12-24T18:00:00Z', 100, 111, 95, close, 1010];
      expect(await load('1d', NY, [...day, later(106)])).toEqual([
        ['2026-12-23', 98, 101, 97, 100, 900],
        ['2026-12-24', 100, 111, 95, 106, 1010],
      ]);
      expect((await load('1d', NY, [...day, later(null)])).at(-1)).toEqual(['2026-12-24', 100, 110, 95, 105, 1000]);
    });

    // Yahoo sent ^AXJO twice for 24 December 2026, the same prices with volume 299,900 and then 0.
    // Nobody can untrade shares, so of two volumes for one day the larger is the fuller count.
    it.each([[299_900, 0, 299_900], [0, 299_900, 299_900], [299_900, null, 299_900], [null, 0, 0], [null, null, null]])(
      'of volumes %s and then %s for one day keeps %s', async (first, second, kept) => {
        expect(await load('1d', 'Australia/Sydney', [
          ['2026-12-23T23:00:00Z', 100, 110, 95, 105, first],
          ['2026-12-24T03:10:00Z', 100, 110, 95, 105, second],
        ])).toEqual([['2026-12-24', 100, 110, 95, 105, kept]]);
      },
    );

    it('keeps every intraday bar', async () => {
      expect(await load('5m', NY, [
        ['2026-12-24T17:55:00Z', 100, 110, 95, 105, 1000],
        ['2026-12-24T18:00:00Z', 105, 105, 105, 105, 0],
      ])).toHaveLength(2);
    });
  });

  it.each(['1d', '1wk', '1mo'])('asks Yahoo for years, not max, to get %s bars', async (interval) => {
    // With range=max Yahoo picks the bar size itself: quarters for an old company, weeks for a new one.
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(chartPayload)));
    await fetchYahooHistory('AAPL', 'max', interval);
    const params = fetchMock.mock.calls[0][0].searchParams;
    expect([params.get('range'), params.get('interval')]).toEqual(['100y', interval]);
  });

  describe('a price of 0 (MR-12)', () => {
    it('is missing in a Yahoo history', async () => {
      const payload = structuredClone(chartPayload);
      payload.chart.result[0].indicators.quote[0] = { open: [0, 101], high: [103, 0], low: [97, 0], close: [100, 0], volume: [0, 2_000] };
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(payload)));
      expect(await fetchYahooHistory('AAPL')).toMatchObject([
        { open: null, high: 103, low: 97, close: 100, volume: 0 }, // nothing traded is a real volume
        { open: 101, high: null, low: null, close: null, volume: 2_000 },
      ]);
    });

    it('is missing in a Twelve Data history', async () => {
      vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
      vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(twelveResponse({
        values: [{ datetime: '2026-03-30', open: '0', high: '103', low: '0.00', close: '102', volume: '0' }],
      }));
      expect(await fetchYahooHistory('AAPL')).toMatchObject([{ open: null, high: 103, low: null, close: 102, volume: 0 }]);
    });

    it('is never quoted', async () => {
      // Yahoo's quote says 0, so the last two daily closes are used: 100, then 102.
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify({ quoteResponse: { result: [{ regularMarketPrice: 0 }] } })))
        .mockResolvedValueOnce(new Response(JSON.stringify(chartPayload)));
      await expect(fetchQuote('AAPL')).resolves.toMatchObject({ regularMarketPrice: 102, partial: true });

      vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
      vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify({ close: '0.00' })))
        .mockResolvedValueOnce(new Response(JSON.stringify({ quoteResponse: { result: [{ regularMarketPrice: 101 }] } })));
      await expect(fetchQuote('AAPL')).resolves.toMatchObject({ regularMarketPrice: 101, source: 'yahoo' });
    });

    it('is missing in every price of a Twelve Data quote', async () => {
      vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
      vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
        close: '101', previous_close: '0.00', open: '0', high: '103', low: '0', volume: '0', change: '0',
        fifty_two_week: { low: '0.0000', high: '150' },
      })));
      await expect(fetchQuote('AAPL')).resolves.toMatchObject({
        regularMarketPrice: 101, regularMarketPreviousClose: null, regularMarketOpen: null,
        regularMarketDayHigh: 103, regularMarketDayLow: null, fiftyTwoWeekLow: null, fiftyTwoWeekHigh: 150,
        regularMarketVolume: 0, regularMarketChange: 0, // no trades and no change are real figures
      });
    });
  });

  describe('Twelve Data sessions (MR-11)', () => {
    beforeEach(() => {
      vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
      vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    });
    const sessions = async (range, interval, values, zone = 'America/New_York') => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(twelveResponse({
        meta: { currency: 'USD', exchange_timezone: zone },
        values: values.map((datetime) => ({ datetime, close: '102' })),
      }));
      return (await fetchYahooHistory('AAPL', range, interval)).map((row) => row.date.slice(0, 16));
    };
    // Sessions either side of a weekend and a holiday, two bars each.
    const DAYS = ['2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-28'];
    const bars = DAYS.flatMap((day) => [`${day} 14:30:00`, `${day} 14:45:00`]);

    it('returns the last session for 1d and the last five for 5d', async () => {
      expect(await sessions('1d', '5m', bars)).toEqual(['2026-12-28T14:30', '2026-12-28T14:45']);
      const five = await sessions('5d', '15m', bars);
      expect(five).toHaveLength(10);
      expect(five[0]).toBe('2026-12-21T14:30');
    });

    it('counts sessions by the exchange, not by the UTC date', async () => {
      // One Sydney session, 24 December from 10:00 to 16:00 there, crosses midnight UTC.
      expect(await sessions('1d', '5m', ['2026-12-22 23:00:00', '2026-12-23 23:00:00', '2026-12-24 01:00:00'], 'Australia/Sydney'))
        .toEqual(['2026-12-23T23:00', '2026-12-24T01:00']);
    });

    it('returns five daily bars for 5d', async () => {
      expect(await sessions('5d', '1d', DAYS)).toEqual(DAYS.slice(1).map((day) => `${day}T00:00`));
    });
  });

  it('does not silently turn an unsupported intraday interval into daily history', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(unauthorizedResponse('Unavailable'));

    await expect(fetchYahooHistory('AAPL', '1mo', '2m')).rejects.toThrow('HTTP 401');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('parses intraday bars explicitly as UTC and skips malformed rows', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(twelveResponse({
      values: [
        { datetime: '2026-03-31 12:30:00', close: '102', volume: null },
        { datetime: 'invalid', close: '102', volume: '1' },
        { datetime: '2026-02-30 12:30:00', close: '102' },
        { datetime: '2026-03-31 25:30:00', close: '102' },
        { datetime: '2026-03-31 12:25:00', close: '101', volume: '0' },
      ],
    }));

    const history = await fetchYahooHistory('AAPL', '1d', '5m');
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ date: '2026-03-31T12:25:00.000Z', volume: 0, datePrecision: 'timestamp' });
    expect(history[1]).toMatchObject({ date: '2026-03-31T12:30:00.000Z', volume: null, datePrecision: 'timestamp' });
  });

  it('marks daily values as exchange session dates and preserves unknown volume and currency', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(twelveResponse({
      meta: { exchange_timezone: 'Asia/Tokyo' },
      values: [{ datetime: '2026-03-31', open: '', high: 'NaN', low: false, close: '102' }],
    }));

    await expect(fetchYahooHistory('TEST')).resolves.toMatchObject([{
      date: '2026-03-31T00:00:00.000Z', datePrecision: 'date', exchangeTimezone: 'Asia/Tokyo',
      currency: null, volume: null, open: null, high: null, low: null,
    }]);
  });

  it('discloses capped history instead of claiming full requested coverage', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(twelveResponse({
      values: Array.from({ length: 5000 }, () => ({ datetime: '2026-03-31 12:30:00', close: '102' })),
    }));

    const history = await fetchYahooHistory('AAPL', '1y', '5m');
    expect(history[0].historyMayBeTruncated).toBe(true);
  });

  it('uses native Twelve Data quotes with ten-period volume and actual quote time', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      symbol: 'TEST', currency: 'CAD', close: '102', volume: null, average_volume: '1500',
      previous_close: '100', percent_change: '2', timestamp: 1_700_000_000, last_quote_at: 1_700_086_400,
    })));

    await expect(fetchQuote('TEST')).resolves.toMatchObject({
      source: 'twelvedata', regularMarketPrice: 102, regularMarketChangePercent: 2,
      averageDailyVolume10Day: 1500, regularMarketVolume: null, currency: 'CAD',
      asOf: '2023-11-15T22:13:20.000Z', partial: false,
    });
    expect(fetchMock.mock.calls[0][0].searchParams.get('volume_time_period')).toBe('10');
  });

  it('does not treat a candle opening timestamp as fresh quote time', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ close: '102', timestamp: 1_700_000_000 })));

    await expect(fetchQuote('TEST')).resolves.toMatchObject({ asOf: null, currency: null });
  });

  it('falls back to Yahoo quotes after Twelve Data fails without mixing quote fields', async () => {
    vi.stubEnv('TWELVE_DATA_API_KEY', 'test-key');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'twelvedata');
    vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ quoteResponse: { result: [{ regularMarketPrice: 102, currency: 'USD' }] } })));

    await expect(fetchQuote('TEST')).resolves.toMatchObject({ source: 'yahoo', regularMarketPrice: 102, currency: 'USD' });
  });

  it.each(['http', 'network', 'json'])('does not leak API keys through %s provider errors', async (failure) => {
    const secret = 'test-secret-must-not-leak';
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    if (failure === 'http') {
      fetchMock.mockResolvedValueOnce(new Response(`URL includes apikey=${secret}`, { status: 401, statusText: secret }));
    } else if (failure === 'network') {
      fetchMock.mockRejectedValueOnce(new Error(`Failed https://provider.invalid/?apikey=${secret}`));
    } else {
      fetchMock.mockResolvedValueOnce(new Response(`invalid json ${secret}`));
    }

    const result = fetchYahooProfile('TEST');
    await expect(result).rejects.toThrow(/^Market data /);
    await expect(result).rejects.not.toThrow(secret);
  });
});

function twelveResponse(overrides = {}) {
  return new Response(JSON.stringify({
    status: 'ok',
    meta: { currency: 'USD', exchange_timezone: 'America/New_York' },
    values: [{ datetime: '2026-03-31', open: '100', high: '103', low: '99', close: '102', volume: '2000' }],
    ...overrides,
  }));
}
