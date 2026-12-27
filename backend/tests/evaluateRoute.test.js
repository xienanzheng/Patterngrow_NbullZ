import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';

// 250 weekday bars that end in December 2024.
const days = [];
for (let time = Date.parse('2024-12-18T14:30:00Z'); days.length < 250; time -= 86_400_000) {
  if (![0, 6].includes(new Date(time).getUTCDay())) days.unshift(time / 1000);
}
const bars = days.map((time, i) => ({ time, close: 100 * Math.exp(0.001 * i) * (1 + 0.01 * Math.sin(i / 5)) }));
let sent;
let asked;

beforeEach(() => {
  sent = bars;
  vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
  vi.stubEnv('TWELVE_DATA_API_KEY', '');
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
    const { searchParams } = new URL(target);
    asked = `${searchParams.get('range')} ${searchParams.get('interval')}`;
    const column = (change) => sent.map(({ close }) => (close == null ? null : close + change));
    return new Response(JSON.stringify({ chart: { result: [{
      timestamp: sent.map(({ time }) => time),
      meta: { currency: 'USD', exchangeTimezoneName: 'America/New_York' },
      indicators: { quote: [{ open: column(0), high: column(1), low: column(-1), close: column(0), volume: sent.map(() => 1_000_000) }] },
    }] } }));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('GET /api/analytics/evaluate', () => {
  it('400 without symbol', async () => {
    const res = await request(app).get('/api/analytics/evaluate');
    expect(res.status).toBe(400);
  });

  it('tells an unknown ticker, a silent provider and too short a history apart', async () => {
    const ask = async () => {
      const { status, body } = await request(app).get('/api/analytics/evaluate?symbol=TEST');
      return { status, ...body };
    };
    fetch.mockResolvedValueOnce(new Response('', { status: 404 }));
    expect(await ask()).toMatchObject({ status: 404, code: 'SYMBOL_NOT_FOUND', error: expect.stringContaining('No stock found') });
    fetch.mockResolvedValueOnce(new Response('', { status: 500 }));
    expect(await ask()).toEqual({ status: 503, code: 'PROVIDER_UNAVAILABLE', error: 'Prices are unavailable. Please try again shortly.' });
    sent = bars.slice(-50);
    expect(await ask()).toEqual({ status: 422, error: 'Need at least 166 bars for 4 folds of horizon 10; got 50.' });
  });

  it('returns forecast table, baseline, strategy and directional block', async () => {
    const res = await request(app).get('/api/analytics/evaluate?symbol=TEST&horizon=10&folds=3');
    expect(res.status).toBe(200);
    expect(res.body.forecasts.map((f) => [f.model, f.label])).toEqual([
      ['steady', 'Last price kept (used now)'], ['drift', 'One-year trend (old method)'], ['ar', 'Autoregression (old method)'],
    ]);
    expect(res.body.baseline.model).toBe('naive');
    expect(res.body.forecasts[0]).toMatchObject({ mae: res.body.baseline.mae, directionalAccuracy: null, folds: 3 });
    expect(res.body.forecasts[1].directionalAccuracy).toBeTypeOf('number');
    expect(res.body.strategy.indicator).toBe('sma');
    expect(res.body.forecasts[0].mae).toBeTypeOf('number');
    expect(res.body.directional).toMatchObject({ accuracy: expect.any(Number), baselineUpShare: expect.any(Number) });
  });

  it('asks for 100 years of daily bars for the whole history', async () => {
    // With `max` Yahoo chooses its own bar size, often quarters.
    expect((await request(app).get('/api/analytics/evaluate?symbol=TEST&range=max')).status).toBe(200);
    expect(asked).toBe('100y 1d');
  });

  it('leaves out days without a price everywhere, the direction model included', async () => {
    const without = (await request(app).get('/api/analytics/evaluate?symbol=TEST')).body;
    // Saturdays without a price in the middle and near the end, and a last day without one.
    const saturday = (i) => ({ time: days[i] + 86_400, close: null });
    const fridays = bars.map((_, i) => i).filter((i) => new Date(days[i] * 1000).getUTCDay() === 5);
    sent = bars.flatMap((bar, i) => ([fridays.at(-1), fridays.at(-25)].includes(i) ? [bar, saturday(i)] : [bar]));
    sent.push({ time: days.at(-1) + 86_400, close: null });
    expect(sent).toHaveLength(253);
    const withGaps = (await request(app).get('/api/analytics/evaluate?symbol=TEST')).body;
    expect(withGaps.directional.probUp).toBeTypeOf('number');
    expect(withGaps).toEqual(without);
  });
});
