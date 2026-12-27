import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { buildTechnicalSummary, computeConvictionScore, computeSignals, confirmedState, MODEL_BASIS, rangeText } from '../utils/computeSignals.js';
import { computeEnsembleScoreSeries, DEFAULT_ENSEMBLE_WEIGHTS, normalizeEnsembleWeights, POSITION_SIZING } from '../utils/backtesting.js';
import { calculateADX, calculateBollingerBands, calculateMACD, calculateRSI, calculateSMA, calculateStochasticOscillator, ema } from '../utils/indicators.js';

const mk = (closes) => closes.map((c, i) => ({
  date: new Date(Date.UTC(2024, 0, 1 + i)).toISOString(),
  close: c, high: c * 1.01, low: c * 0.99, open: c, volume: 1_000_000,
}));

describe('confirmedState', () => {
  it('needs n consecutive confirmations', () => {
    expect(confirmedState([60, 65, 72], (v) => v >= 70, 2)).toBe(false); // one bar only
    expect(confirmedState([60, 71, 72], (v) => v >= 70, 2)).toBe(true);
    // a null (data gap) inside the tail breaks consecutiveness
    expect(confirmedState([72, null, 71], (v) => v >= 70, 2)).toBe(false);
    expect(confirmedState([75, null, null, 72], (v) => v >= 70, 2)).toBe(false);
  });
});

describe('computeConvictionScore', () => {
  it('is bearish after a sustained selloff', () => {
    const closes = Array.from({ length: 80 }, (_, i) => 200 - i * 1.5);
    const { score, label, votes } = computeConvictionScore(mk(closes));
    expect(score).toBeLessThan(0);
    expect(['Sell', 'Medium Sell', 'Strong Sell', 'Neutral']).toContain(label);
    expect(votes.sma).toBe(-1);
  });

  it('score stays within [-1, 1] and exposes all six votes', () => {
    const { score, votes } = computeConvictionScore(mk(Array.from({ length: 80 }, (_, i) => 100 + i)));
    expect(score).toBeGreaterThanOrEqual(-1);
    expect(score).toBeLessThanOrEqual(1);
    expect(Object.keys(votes).sort()).toEqual(['adx', 'bollinger', 'macd', 'rsi', 'sma', 'stochastic']);
  });

  it('is withheld, not neutral, until the MACD signal line exists', () => {
    // The slowest input: 26 closes for MACD and 9 readings of it for the signal line, 26 + 9 - 1 = 34.
    const rising = mk(Array.from({ length: 34 }, (_, i) => 100 + i));
    for (const tooShort of [rising.slice(0, 3), rising.slice(1)]) {
      expect(computeConvictionScore(tooShort)).toMatchObject({
        score: 0, label: 'Not enough history', insufficientData: true, inputs: { validCloseCount: tooShort.length, requiredCloseCount: 34 },
      });
    }
    const scored = computeConvictionScore(rising);
    expect(scored).not.toHaveProperty('insufficientData');
    expect(scored.votes.macd).toBe(1);
  });

  it('has no view on a price that does not move', () => {
    // Twenty times 100.1 do not add up to 2002 exactly in binary, so the average is not exactly 100.1.
    const flat = mk(Array(60).fill(100.1));
    const { votes, score, label } = computeConvictionScore(flat);
    expect(votes).toEqual({ sma: 0, rsi: 0, macd: 0, bollinger: 0, stochastic: 0, adx: 0 });
    expect([score, label]).toEqual([0, 'Neutral']);
    expect(computeEnsembleScoreSeries(flat)).toEqual(Array(60).fill(0));
  });

  it('gives identical scores and labels for omitted and explicit default weights', () => {
    const history = mk(Array.from({ length: 40 }, (_, i) => 100 + i));
    const omitted = computeConvictionScore(history);
    const explicit = computeConvictionScore(history, { ...DEFAULT_ENSEMBLE_WEIGHTS });
    expect(omitted.votes).toEqual({ sma: 1, rsi: -1, macd: 1, bollinger: 0, stochastic: -1, adx: 1 });
    expect(omitted.score).toBe(0.15);
    expect(omitted.label).toBe('Buy');
    expect(explicit).toEqual(omitted);
    expect(computeConvictionScore(history, {})).toEqual(omitted);
    expect(computeConvictionScore(history, { sma: 0, rsi: 0, macd: 0, bollinger: 0, stochastic: 0, adx: 0 })).toEqual(omitted);
  });

  it.each([
    [1, 'Strong Buy'], [0.6, 'Strong Buy'], [0.599999999, 'Medium Buy'],
    [0.35, 'Medium Buy'], [0.349999999, 'Buy'], [0.3499, 'Buy'],
    [0.15, 'Buy'], [0.149999999, 'Neutral'], [0, 'Neutral'],
    [-0.15, 'Neutral'], [-0.150000001, 'Sell'], [-0.3499, 'Sell'],
    [-0.349999999, 'Sell'], [-0.35, 'Medium Sell'],
    [-0.599999999, 'Medium Sell'], [-0.6, 'Strong Sell'], [-1, 'Strong Sell'],
  ])('classifies the actual weighted score %s as %s without presentation rounding', (target, expectedLabel) => {
    // In this real history SMA contributes +1, RSI -1, and Bollinger 0.
    // Weight those known votes to exercise every actual classification boundary.
    const history = mk(Array.from({ length: 40 }, (_, i) => 100 + i));
    const weights = {
      sma: Math.max(target, 0), rsi: Math.max(-target, 0),
      bollinger: 1 - Math.abs(target), macd: 0, stochastic: 0, adx: 0,
    };
    const result = computeConvictionScore(history, weights);
    expect(result.votes).toMatchObject({ sma: 1, rsi: -1, bollinger: 0 });
    expect(result.score).toBe(target);
    expect(result.label).toBe(expectedLabel);
    expect(result.scorePrecision).toBe(12);
  });

  it('exposes the actual measured basis, weighted contributions, and stateless calculation version', () => {
    const history = mk(Array.from({ length: 80 }, (_, i) => 100 + Math.sin(i / 7) * 10 + i * 0.2));
    const weights = { sma: 0.5 };
    const result = computeConvictionScore(history, weights);
    const rsi = calculateRSI(history);
    const macd = calculateMACD(history);
    const bands = calculateBollingerBands(history);
    const adx = calculateADX(history);
    expect(result).toMatchObject({
      normalizedWeights: normalizeEnsembleWeights(weights),
      calculationVersion: 'ensemble-conviction.v4',
      previousDecisionsUsed: false,
      scorePrecision: 12,
      inputs: { barCount: 80, validCloseCount: 80, requiredCloseCount: 34 },
      measurements: {
        close: history.at(-1).close,
        sma20: calculateSMA(history).at(-1),
        rsi14: rsi.at(-1),
        rsiSmoothed3: ema(rsi, 3).at(-1),
        macd: macd.macd.at(-1),
        macdSignal: macd.signal.at(-1),
        macdDivergence: macd.macd.at(-1) - macd.signal.at(-1),
        bollingerUpper: bands.upper.at(-1),
        bollingerLower: bands.lower.at(-1),
        stochasticK14: calculateStochasticOscillator(history).percentK.at(-1),
        adx14: adx.adx.at(-1), plusDI: adx.plusDI.at(-1), minusDI: adx.minusDI.at(-1),
      },
    });
    expect(result.measurements.rsiSmoothed3).not.toBe(result.measurements.rsi14);
    for (const key of Object.keys(result.votes)) {
      expect(result.contributions[key]).toBe(result.normalizedWeights[key] * result.votes[key]);
    }
    expect(result.rawScore).toBe(Object.values(result.contributions).reduce((sum, contribution) => sum + contribution, 0));
    expect(result.score).toBe(Number(result.rawScore.toFixed(result.scorePrecision)));
    // Another calculation cannot influence this result or reuse its mutable state.
    computeConvictionScore(mk(Array.from({ length: 80 }, (_, i) => 200 - i)));
    expect(computeConvictionScore(history, weights)).toEqual(result);
  });

  it('provides explicit missing measurements and fresh metadata for insufficient data', () => {
    const history = mk([100, null, 102]);
    const result = computeConvictionScore(history, { sma: 1 });
    expect(result.inputs).toEqual({ barCount: 3, validCloseCount: 2, requiredCloseCount: 34 });
    expect(result.insufficientData).toBe(true);
    expect(Object.values(result.measurements).every((value) => value === null)).toBe(true);
    expect(Object.values(result.contributions).every((value) => value === 0)).toBe(true);
    expect(result.previousDecisionsUsed).toBe(false);
    result.votes.sma = 1;
    expect(computeConvictionScore(history).votes.sma).toBe(0);
  });
});

describe('one basis for every model', () => {
  const DAY = 86_400;
  const lastBar = Date.parse('2026-01-30T14:30:00Z') / 1000;
  const wave = (length, from) => Array.from({ length }, (_, i) => from + Math.sin(i / 9) * 8 + i * 0.05 + (i * 7919 % 13) / 10);
  let daily;
  let requests;

  const chart = (closes, step) => new Response(JSON.stringify({ chart: { result: [{
    timestamp: closes.map((_, i) => lastBar - (closes.length - 1 - i) * step),
    meta: { currency: 'USD', exchangeTimezoneName: 'America/New_York' },
    indicators: { quote: [{
      open: closes, close: closes, volume: closes.map((_, i) => 1e6 + (i % 5) * 1e4),
      high: closes.map((close) => close && close + 1), low: closes.map((close) => close && close - 1),
    }] },
  }] } }));

  beforeEach(() => {
    daily = wave(250, 100);
    requests = [];
    vi.stubEnv('TWELVE_DATA_API_KEY', '');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
      const { pathname, searchParams } = new URL(target);
      if (!pathname.startsWith('/v8/finance/chart/')) return new Response('', { status: 401 });
      const request = `${searchParams.get('range')} ${searchParams.get('interval')}`;
      requests.push(request);
      if (request === '1d 5m') return chart(wave(78, 300), 300);
      if (request === '5y 1wk') return chart(wave(260, 50), 7 * DAY);
      return chart(request === '3mo 1d' ? daily.slice(-63) : daily, DAY);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('gives the same score and forecast on every chart range', async () => {
    const year = await computeSignals('AAPL', { range: '1y', interval: '1d' });
    expect(MODEL_BASIS).toEqual({ range: '1y', interval: '1d' });
    expect(year.modelBasis).toEqual({
      range: '1y', interval: '1d', bars: 250, asOf: '2026-01-30T14:30:00.000Z',
      priceDate: '2026-01-30', lastClose: daily.at(-1), source: 'yahoo', quality: 'ok',
      recentCloses: daily.slice(-15).map((close, index) => ({ date: `2026-01-${16 + index}`, close })),
    });
    expect(year.forecast).toHaveLength(60);
    expect(year.forecast.every((point) => point.value === daily.at(-1))).toBe(true);
    expect(year.forecastInputs).toEqual({ validCloseCount: 250, requiredCloseCount: 126, holidaysKnown: true });
    expect(year.technicalSummary).toContain(`${rangeText(year.forecast, 'USD')}.`);
    expect(year.technicalSummary).toMatch(/ 80% range in 60 trading days: \$\d+\.\d\d to \$\d+\.\d\d\. /);
    // The last price is no target, and the chance of a rise was right no more often than a guess.
    expect(year).not.toHaveProperty('priceTargets');
    expect(year).not.toHaveProperty('directional');

    for (const [range, interval, bars] of [['1d', '5m', 78], ['3mo', '1d', 63], ['5y', '1wk', 260]]) {
      const other = await computeSignals('AAPL', { range, interval });
      for (const key of ['forecast', 'forecastInputs', 'conviction', 'modelBasis']) {
        expect(other[key], `${key} on ${range}`).toEqual(year[key]);
      }
      // The chart itself still follows the request.
      expect(other).toMatchObject({ range, interval });
      expect(other.history).toHaveLength(bars);
      expect(other.signals).toHaveLength(bars);
      expect(other.latestClose).toBe(other.history.at(-1).close);
    }
  });

  it('asks for the daily year once when the chart already shows it', async () => {
    await computeSignals('AAPL');
    expect(requests.filter((request) => request === '1y 1d')).toHaveLength(1);
  });

  it('draws the price of a new listing but scores and forecasts nothing', async () => {
    daily = wave(20, 100);
    const payload = await computeSignals('NEWCO');
    expect(payload.history).toHaveLength(20);
    expect(payload.latestClose).toBe(daily.at(-1));
    expect(payload.modelBasis.bars).toBe(20);
    expect(payload).toMatchObject({
      forecast: [], forecastInputs: { validCloseCount: 20, requiredCloseCount: 126 },
      conviction: { insufficientData: true },
    });
    expect(payload.technicalSummary).toContain('Forecast: not enough history. Signal score: not enough history.');
    expect(payload.technicalSummary).not.toContain('Neutral');
  });

  it('counts finished days only towards a forecast', async () => {
    daily = wave(126, 100);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-30T18:00:00Z') }); // 13:00 in New York on the last day
    try {
      const trading = await computeSignals('AAPL');
      expect(trading).toMatchObject({ forecast: [], forecastInputs: { validCloseCount: 125, requiredCloseCount: 126 } });
      expect(trading.conviction).not.toHaveProperty('insufficientData');
      // Today's price is not a close yet.
      expect(trading.modelBasis.recentCloses.at(-1)).toEqual({ date: '2026-01-29', close: daily.at(-2) });
      vi.setSystemTime(new Date('2026-01-30T22:00:00Z'));
      expect((await computeSignals('AAPL')).forecast).toHaveLength(60);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the score and the forecast when the newest bar has no price yet', async () => {
    daily = [...wave(249, 100), null];
    const payload = await computeSignals('AAPL');
    expect(payload.modelBasis).toMatchObject({ bars: 249, priceDate: '2026-01-29', lastClose: daily.at(-2), quality: 'partial' });
    expect(payload.conviction).not.toHaveProperty('insufficientData');
    expect(payload.forecast).toHaveLength(60);
  });

  it('fails rather than showing a chart with silently missing models', async () => {
    fetch.mockImplementation(async (target) => (
      new URL(target).searchParams.get('interval') === '5m' ? chart(wave(78, 300), 300) : new Response('', { status: 500 })
    ));
    await expect(computeSignals('AAPL', { range: '1d', interval: '5m' })).rejects.toThrow('Market data is unavailable');
  });

  it.each(['drift', 'ar', 'montecarlo', 'simple', 'arima', 'holt', 'prophet', 'lstm'])('gives the one forecast there is to a link that says %s', async (forecastModel) => {
    const response = await request(app).get(`/api/analytics/insights?symbol=AAPL&forecastModel=${forecastModel}`);
    expect(response.status).toBe(200);
    expect(response.body.forecastModel).toBe('steady');
    expect(response.body.forecast).toHaveLength(60);
    for (const gone of ['forecastCloud', 'forecastVol']) expect(response.body).not.toHaveProperty(gone);
  });
});

describe('bars before the chart', () => {
  const STEP = { '5m': 300, '15m': 900, '1d': 86_400, '1wk': 7 * 86_400, '1mo': 30.5 * 86_400 };
  // How many bars Yahoo sends for each request the tests make, all ending on the same bar.
  const LENGTHS = {
    '1d 5m': 78, '5d 5m': 390, '5d 15m': 130, '1mo 15m': 546,
    '1mo 1d': 21, '3mo 1d': 63, '6mo 1d': 125, '1y 1d': 250, '2y 1d': 500,
    '5y 1wk': 260, '10y 1wk': 520, '100y 1mo': 300,
    '100y 1d': 5_003,
  };
  const closeAt = (age) => 100 + Math.sin(age / 6) * 9; // `age` 0 is the newest bar
  let price;
  let requests;
  let fails;
  let delays; // milliseconds a request takes

  beforeEach(() => {
    price = (age) => ({ close: closeAt(age) });
    requests = new Set();
    fails = [];
    delays = {};
    vi.stubEnv('TWELVE_DATA_API_KEY', '');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
      const { pathname, searchParams } = new URL(target);
      if (!pathname.startsWith('/v8/finance/chart/')) return new Response('', { status: 401 });
      const [range, interval] = [searchParams.get('range'), searchParams.get('interval')];
      requests.add(`${range} ${interval}`);
      const length = LENGTHS[`${range} ${interval}`];
      const delay = delays[`${range} ${interval}`];
      if (delay) await new Promise((resolve) => { setTimeout(resolve, delay); });
      if (!length || fails.includes(`${range} ${interval}`)) return new Response('', { status: 422 });
      const rows = Array.from({ length }, (_, i) => {
        const age = length - 1 - i;
        const { close, open = close } = price(age, interval);
        return { time: Date.parse('2026-01-30T14:30:00Z') / 1000 - Math.round(age * STEP[interval]), open, close };
      });
      const column = (read) => rows.map(({ open, close }) => (close == null ? null : read(open, close)));
      return new Response(JSON.stringify({ chart: { result: [{
        timestamp: rows.map(({ time }) => time),
        meta: { currency: 'USD', exchangeTimezoneName: 'America/New_York' },
        indicators: { quote: [{
          open: column((open) => open), close: column((_, close) => close), volume: column(() => 1000),
          high: column((open, close) => Math.max(open, close) + 1), low: column((open, close) => Math.min(open, close) - 1),
        }] },
      }] } }));
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('come from the daily year the score reads when the chart is shorter', async () => {
    const { history, warmup, quote } = await computeSignals('AAPL', { range: '1mo', interval: '1d' });
    // All at once: the price at the top is from the same year, so nothing waits for a second round of requests.
    expect(requests).toEqual(new Set(['1mo 1d', '1y 1d']));
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    expect(quote).toMatchObject({ regularMarketPrice: closeAt(0), regularMarketPreviousClose: closeAt(1), currency: 'USD', source: 'yahoo' });
    expect(history).toHaveLength(21);
    expect(warmup).toHaveLength(60);
    // Oldest first and without a gap: the 60 bars of age 80 to 21, then the 21 on the chart.
    expect([...warmup, ...history].map((row) => row.close)).toEqual(Array.from({ length: 81 }, (_, i) => closeAt(80 - i)));
    expect(warmup.at(-1).date < history[0].date).toBe(true);
    expect(Object.keys(warmup[0])).toEqual(Object.keys(history[0]));
  });

  it.each([
    ['1y', '1d', '2y 1d'], ['1d', '5m', '5d 5m'], ['5d', '15m', '1mo 15m'], ['5y', '1wk', '10y 1wk'],
  ])('come from one longer request for %s / %s', async (range, interval, longer) => {
    const { history, warmup } = await computeSignals('AAPL', { range, interval });
    expect(requests).toContain(longer);
    expect(warmup).toHaveLength(60);
    expect(warmup.at(-1).date < history[0].date).toBe(true);
  });

  it('are none when the chart already starts at the first price', async () => {
    expect((await computeSignals('AAPL', { range: 'max', interval: '1mo' })).warmup).toEqual([]);
  });

  it('are none, and nothing fails, when they cannot be loaded', async () => {
    fails = ['5d 5m'];
    const { history, warmup } = await computeSignals('AAPL', { range: '1d', interval: '5m' });
    expect([history.length, warmup]).toEqual([78, []]);
  });

  it.each([[1_000, 60], [8_000, 0]])('hold the answer up for at most two seconds: after %i ms there are %i', async (delay, count) => {
    delays = { '2y 1d': delay };
    vi.useFakeTimers();
    try {
      let payload;
      computeSignals('AAPL').then((result) => { payload = result; });
      for (let waited = 0; !payload && waited < 2_500; waited += 100) await vi.advanceTimersByTimeAsync(100);
      expect(payload?.history).toHaveLength(250);
      expect(payload.warmup).toHaveLength(count);
    } finally {
      vi.useRealTimers();
    }
  });

  it('are not needed for the whole daily history, which stops at 5,000 bars', async () => {
    const { history, warmup, research } = await computeSignals('AAPL', { range: 'max', interval: '1d' });
    // 5,003 bars were sent; the three oldest, of age 5,002 to 5,000, are left out.
    expect(history).toHaveLength(5_000);
    expect(history[0].close).toBe(closeAt(4_999));
    expect(history.at(-1).close).toBe(closeAt(0));
    expect(research.quality.historyMayBeTruncated).toBe(true);
    expect(warmup).toEqual([]);
  });

  it('settle the readings of a chart too short for them', async () => {
    const { history, warmup, indicatorSnapshots } = await computeSignals('AAPL', { range: '1mo', interval: '1d' });
    const all = [...warmup, ...history];
    expect(calculateADX(history).adx.at(-1)).toBeNull(); // 21 bars; ADX needs 28
    const { adx, plusDI, minusDI } = calculateADX(all);
    expect(indicatorSnapshots.adx).toMatchObject({ adx: adx.at(-1), plusDI: plusDI.at(-1), minusDI: minusDI.at(-1) });
    const { macd, signal } = calculateMACD(all);
    expect(indicatorSnapshots.macd).toEqual({ macd: macd.at(-1), signal: signal.at(-1), divergence: macd.at(-1) - signal.at(-1) });
  });

  it('count only the signals on the chart, and trade on the one just before it', async () => {
    // 100 until the bar before the chart falls to 80. Of 20 closes the mean is 99 and the deviation
    // the root of 19, so the lower band is at 90.28 and the fall is a strong buy. The chart opens at
    // 80 and closes at 88, back at 99 from the second day.
    price = (age) => (age > 21 ? { close: 100 } : age === 21 ? { close: 80 } : age === 20 ? { open: 80, close: 88 } : { close: 99 });
    const payload = await computeSignals('AAPL', { range: '1mo', interval: '1d', indicator: 'bollinger' });
    expect(payload.signals).toHaveLength(21);
    const buys = payload.signals.filter((entry) => entry.numericSignal > 0).length;
    expect(payload.signalSummary.buy).toBe(buys);
    // All 10,000 is invested at the first open: 0.1% commission, then a price of 80 plus 0.05%.
    expect(payload.simulation).toHaveLength(21);
    expect(payload.simulation[0].value).toBeCloseTo((10_000 * 0.999 * 88) / 80.04, 6);
    expect(payload.simulationSummary).toMatchObject({ initialCapital: 10_000, trades: 1, sizing: POSITION_SIZING });
  });

  it('simulate nothing for an indicator without a strategy', async () => {
    const payload = await computeSignals('AAPL', { range: '1mo', interval: '1d', indicator: 'vwap' });
    expect(payload.simulation).toEqual([]);
    expect(payload.simulationSummary).toEqual({
      initialCapital: 10_000, finalValue: null, totalReturn: null, trades: null, costsPaid: null, sizing: null,
    });
    expect(payload.technicalSummary).not.toMatch(/signals/i);
  });

  it('do not mix with the current day in an intraday VWAP', async () => {
    // The newest bar is at 09:30 in New York, 114 bars of 5 minutes after midnight there.
    // Today trades at 50 and every day before at 10.
    price = (age, interval) => ({ close: interval === '5m' && age <= 114 ? 50 : 10 });
    const { indicatorSnapshots } = await computeSignals('AAPL', { range: '1d', interval: '5m' });
    expect(indicatorSnapshots.vwap).toBeCloseTo(50, 9);
  });

  it.each([['newest', 0], ['one before', 1]])('leave the latest change blank when the %s has no price', async (_label, missing) => {
    price = (age) => ({ close: age === missing ? null : closeAt(age) });
    const { momentum, technicalSummary } = await computeSignals('AAPL');
    expect(momentum).toBeNull();
    expect(technicalSummary).not.toMatch(/previous session/);
  });

  it('do not bridge a missing day in the day change', async () => {
    price = (age) => ({ close: age === 1 ? null : 100 + age });
    const { quote } = await computeSignals('AAPL');
    expect(quote).toMatchObject({ partial: true, regularMarketPrice: 100, regularMarketPreviousClose: null, regularMarketChangePercent: null });
  });

  it.each([['1y', '1d', 'session'], ['5y', '1wk', 'weekly bar'], ['max', '1mo', 'monthly bar'], ['1d', '5m', '5-minute bar']])(
    'are named for what they are on %s / %s', async (range, interval, name) => {
      price = (age) => ({ close: 1000 - age });
      const { technicalSummary } = await computeSignals('AAPL', { range, interval });
      expect(technicalSummary).toContain(`from the previous ${name}.`);
      expect(technicalSummary).toContain(`RSI has been at 70 or more for at least two ${name}s (3-bar average 100.00, latest 100.00).`);
      expect(technicalSummary).toContain(`ADX has been at 25 or more for at least two ${name}s`);
      if (interval !== '1d') expect(technicalSummary).not.toContain('session');
    },
  );
});

describe('technical summary', () => {
  const NONE = { ...computeConvictionScore([]).measurements };
  const summary = (latest, extra = {}) => buildTechnicalSummary({
    // Three bars alike, so a state that needs two of them holds.
    measurements: Array(3).fill({ ...NONE, ...latest }),
    interval: '1d', momentum: null, signalSummary: null, forecast: [], currency: 'USD',
    conviction: { score: 0.2, label: 'Buy' }, ...extra,
  });
  const END = 'Forecast: not enough history. Signal score: +0.20 (Buy).';

  it('is only the forecast and the score when nothing else was measured', () => {
    expect(summary({})).toBe(END);
    expect(summary({}, { conviction: { insufficientData: true, score: 0, label: 'Not enough history' } }))
      .toBe('Forecast: not enough history. Signal score: not enough history.');
  });

  it.each([
    [1.254, 'Price is up 1.25% from the previous session.'],
    [-1.254, 'Price is down 1.25% from the previous session.'],
    [0, 'Price is level with the previous session.'],
    [-0.004, 'Price is level with the previous session.'], // it would print as 0.00%
  ])('says how the price moved for %s%', (changePercent, sentence) => {
    expect(summary({}, { momentum: { changePercent } })).toBe(`${sentence} ${END}`);
  });

  it('prints the RSI value it tested beside the latest one', () => {
    expect(summary({ rsi14: 67, rsiSmoothed3: 72.9 })).toBe(`RSI has been at 70 or more for at least two sessions (3-bar average 72.90, latest 67.00). ${END}`);
    expect(summary({ rsi14: 31, rsiSmoothed3: 28 })).toBe(`RSI has been at 30 or less for at least two sessions (3-bar average 28.00, latest 31.00). ${END}`);
    expect(summary({ rsi14: 71, rsiSmoothed3: 65 })).toBe(`RSI has not held at 70 or more, or 30 or less, for two sessions (3-bar average 65.00, latest 71.00). ${END}`);
  });

  it.each([
    [1.5, 1, 'MACD is above its signal line (histogram 0.500).'],
    [-3, -1.75, 'MACD is below its signal line (histogram -1.25).'],
    [2, 2, 'MACD is level with its signal line.'],
    [0.00512, 0.001, 'MACD is above its signal line (histogram 0.00412).'], // not 0.00
  ])('reads MACD %s against %s', (macd, macdSignal, sentence) => {
    expect(summary({ close: 3, macd, macdSignal, macdDivergence: macd - macdSignal })).toBe(`${sentence} ${END}`);
  });

  it('confirms a trend only when it lasted, and favours nobody on a tie', () => {
    expect(summary({ adx14: 31.2, plusDI: 30, minusDI: 12.5 }))
      .toBe(`ADX has been at 25 or more for at least two sessions (now 31.20), a confirmed trend. Upward movement is the stronger (+DI 30.00, −DI 12.50). ${END}`);
    expect(summary({ adx14: 18, plusDI: 12.5, minusDI: 30 }))
      .toBe(`ADX is 18.00; a trend is confirmed at 25 or more for two sessions. Downward movement is the stronger (+DI 12.50, −DI 30.00). ${END}`);
    expect(summary({ adx14: 18, plusDI: 20, minusDI: 20 }))
      .toContain('Upward and downward movement are equal (+DI 20.00, −DI 20.00).');
  });

  it.each([
    [125, 'Price is above its upper Bollinger band (120.00).'],
    [75, 'Price is below its lower Bollinger band (80.00).'],
    [100, 'Price is inside its Bollinger bands (80.00 to 120.00).'],
  ])('says where a price of %s is against its bands', (close, sentence) => {
    expect(summary({ close, bollingerUpper: 120, bollingerLower: 80 })).toBe(`${sentence} ${END}`);
  });

  it('counts past signals without a verdict', () => {
    expect(summary({}, { signalSummary: { buy: 3, sell: 1 } })).toBe(`Past signals on this chart: 3 buy, 1 sell. ${END}`);
  });

  it('gives the range of the forecast with its horizon, never its middle', () => {
    const forecast = Array(60).fill({ value: 100, lower: 90, upper: 112.346 });
    expect(summary({}, { forecast })).toBe('80% range in 60 trading days: $90.00 to $112.35. Signal score: +0.20 (Buy).');
    expect(rangeText(forecast.slice(0, 20), 'USD')).toBe('80% range in 20 trading days: $90.00 to $112.35');
    // Pence have no symbol of their own, so every currency but the US dollar is named by its code.
    expect(rangeText([{ value: 1, lower: 0.4321, upper: 1234.5 }], 'GBp')).toBe('80% range in 1 trading day: GBp 0.432 to GBp 1234.50');
    expect(rangeText(forecast, null)).toBe('80% range in 60 trading days: 90.00 to 112.35');
    expect(rangeText([], 'USD')).toBe('Forecast: not enough history');
  });

  it('never prints a signed zero', () => {
    expect(summary({}, { conviction: { score: -0.001, label: 'Neutral' } })).toContain('Signal score: 0.00 (Neutral).');
    expect(summary({}, { conviction: { score: -0.5, label: 'Medium Sell' } })).toContain('Signal score: -0.50 (Medium Sell).');
  });
});
