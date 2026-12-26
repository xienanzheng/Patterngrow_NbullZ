import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeConvictionScore, computeSignals, confirmedState, MODEL_BASIS } from '../utils/computeSignals.js';
import { computeEnsembleScoreSeries, DEFAULT_ENSEMBLE_WEIGHTS, normalizeEnsembleWeights } from '../utils/backtesting.js';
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

  it('gives the same score, forecast and direction on every chart range', async () => {
    const year = await computeSignals('AAPL', { range: '1y', interval: '1d' });
    expect(MODEL_BASIS).toEqual({ range: '1y', interval: '1d' });
    expect(year.modelBasis).toEqual({ range: '1y', interval: '1d', bars: 250, asOf: '2026-01-30T14:30:00.000Z' });
    expect(year.forecast).toHaveLength(60);
    expect(year.directional.probUp).toBeTypeOf('number');

    for (const [range, interval, bars] of [['1d', '5m', 78], ['3mo', '1d', 63], ['5y', '1wk', 260]]) {
      const other = await computeSignals('AAPL', { range, interval });
      for (const key of ['forecast', 'priceTargets', 'conviction', 'directional', 'modelBasis']) {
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
    expect(payload).toMatchObject({ forecast: [], priceTargets: null, directional: null, conviction: { insufficientData: true } });
    expect(payload.technicalSummary).toContain('Signal score: not enough history.');
    expect(payload.technicalSummary).not.toContain('Neutral');
  });

  it('keeps the direction estimate when the newest bar has no price yet', async () => {
    daily = [...wave(249, 100), null];
    const payload = await computeSignals('AAPL');
    expect(payload.modelBasis.bars).toBe(249);
    expect(payload.directional.probUp).toBeTypeOf('number');
  });

  it('fails rather than showing a chart with silently missing models', async () => {
    fetch.mockImplementation(async (target) => (
      new URL(target).searchParams.get('interval') === '5m' ? chart(wave(78, 300), 300) : new Response('', { status: 500 })
    ));
    await expect(computeSignals('AAPL', { range: '1d', interval: '5m' })).rejects.toThrow('Market data is unavailable');
  });

  it.each([['holt', 'drift'], ['simple', 'drift'], ['ar', 'ar']])('reports forecast model %s as %s', async (requested, used) => {
    expect((await computeSignals('AAPL', { forecastModel: requested })).forecastModel).toBe(used);
  });
});
