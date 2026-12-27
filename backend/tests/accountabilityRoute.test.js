import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

// 300 weekday bars at 34 that end on Thursday 24 December 2026.
const times = [];
for (let time = Date.parse('2026-12-24T14:30:00Z'); times.length < 300; time -= 86_400_000) {
  if (![0, 6].includes(new Date(time).getUTCDay())) times.unshift(time / 1000);
}
let asked;
let answer;
let saved;
let followed;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:00:00Z') });
  vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
  vi.stubEnv('TWELVE_DATA_API_KEY', 'made-up');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  asked = [];
  answer = () => ({ chart: { result: [{
    timestamp: times,
    meta: { currency: 'USD', exchangeTimezoneName: 'America/New_York' },
    events: { splits: { 1: { date: Date.parse('2026-08-31T13:30:00Z') / 1000, numerator: 10, denominator: 1 } } },
    indicators: { quote: [{ close: times.map(() => 34) }] },
  }] } });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
    const url = new URL(target);
    if (url.hostname === 'api.twelvedata.com') {
      return Response.json({ meta: { exchange_timezone: 'America/New_York' }, values: times.map((time) => ({ datetime: new Date(time * 1000).toISOString().slice(0, 10), close: '34' })) });
    }
    asked.push(`${url.searchParams.get('range')} ${url.searchParams.get('interval')}`);
    const body = answer();
    return body ? Response.json(body) : new Response('', { status: 500 });
  });
  saved = [{
    snapshot_date: '2026-08-03', forecast_model: 'drift', horizon: 60, last_close: 300, base: 330, lower: 280, upper: 390,
  }];
  followed = ['AAPL'];
  vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
  vi.spyOn(supabaseAdmin, 'from').mockImplementation((table) => {
    if (table === 'watchlists') {
      return { select: () => ({ eq: () => ({ abortSignal: async () => ({ data: followed.map((symbol) => ({ symbol })), error: null }) }) }) };
    }
    let model;
    const query = { eq: (column, value) => { if (column === 'forecast_model') model = value; return query; } };
    for (const step of ['select', 'lte', 'order', 'limit']) query[step] = () => query;
    query.abortSignal = async () => (saved instanceof Error
      ? { data: null, error: saved } : { data: saved.filter((row) => row.forecast_model === model), error: null });
    return query;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const read = async () => {
  const response = await request(app).get('/api/analytics/accountability?symbol=aapl').set('Authorization', 'Bearer made-up');
  expect(response.status).toBe(200);
  return response.body;
};

describe('GET /api/analytics/accountability', () => {
  it('grades a forecast from before a split against prices of its own day', async () => {
    // Monday 3 August + 60 sessions: 20 more in August, 21 in September (Labor Day is off) make 41, then
    // 19 in October end on the 27th. 330 before a ten for one split is 33 a share now, and 280 to 390 is 28 to 39.
    expect(await read()).toEqual({
      symbol: 'AAPL',
      rows: [expect.objectContaining({
        snapshotDate: '2026-08-03', targetDate: '2026-10-27', actualDate: '2026-10-27', model: 'drift',
        lastClose: 30, base: 33, lower: 28, upper: 39, actual: 34, inBand: true, directionHit: true,
      })],
      models: { drift: { graded: 1, bandHitRate: 1, directionHitRate: 1, upShare: 1 } },
    });
    // Two years hold every split since the oldest forecast that is graded.
    expect(asked).toEqual(['2y 1d']);
  });

  it('needs a sign-in, and shows the forecasts of the daily job only to somebody who follows the stock', async () => {
    saved.push({ ...saved[0], forecast_model: 'timesfm-2.5' });
    expect((await request(app).get('/api/analytics/accountability?symbol=aapl')).status).toBe(401);
    expect(Object.keys((await read()).models)).toEqual(['timesfm-2.5', 'drift']);
    followed = ['MSFT'];
    expect(Object.keys((await read()).models)).toEqual(['drift']);
  });

  it('asks for no prices when nothing was saved', async () => {
    saved = [];
    expect(await read()).toEqual({ symbol: 'AAPL', rows: [], models: {} });
    expect(asked).toEqual([]);
  });

  it('says the record is unavailable when it cannot be read, without details', async () => {
    saved = new Error('relation "forecast_log" does not exist at secret-host');
    const body = await read();
    expect(body).toMatchObject({ rows: [], models: {}, note: 'The saved forecasts could not be read.' });
    expect(JSON.stringify([body, console.warn.mock.calls])).not.toContain('secret-host');
  });

  it('grades nothing from prices that come without their splits', async () => {
    answer = () => null; // Yahoo fails and Twelve Data, which reports no splits, answers instead.
    expect(await read()).toEqual({
      symbol: 'AAPL', rows: [], models: {}, note: 'Stock splits are not known right now, so saved forecasts cannot be checked.',
    });
  });
});
