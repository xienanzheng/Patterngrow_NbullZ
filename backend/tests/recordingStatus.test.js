import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../utils/accountability.js', async (importOriginal) => ({
  ...await importOriginal(), isForecastRecordingConfigured: vi.fn(), logForecastSnapshot: vi.fn(),
}));
vi.mock('../utils/computeSignals.js', () => ({ computeSignals: vi.fn() }));
vi.mock('../utils/metadata.js', () => ({
  getTickerMetadata: vi.fn().mockResolvedValue(null), listFacetOptions: vi.fn(),
  listMetadata: vi.fn(), upsertMetadataRows: vi.fn(),
}));
vi.mock('../utils/rateLimits.js', () => {
  const pass = (_req, _res, next) => next();
  return { publicLimiter: pass, chatLimiter: pass, evaluateLimiter: pass };
});

const { normalizeEnsembleWeights } = await import('../utils/backtesting.js');
const { computeSignals } = await import('../utils/computeSignals.js');
const { isForecastRecordingConfigured, logForecastSnapshot } = await import('../utils/accountability.js');
const { supabaseAdmin } = await import('../utils/supabaseClient.js');
const analyticsRouter = (await import('../routes/analytics.js')).default;
const app = express();
app.use('/api/analytics', analyticsRouter);
const payload = () => ({
  symbol: 'AAPL', latestClose: 100, dataSource: 'yahoo', forecastModel: 'steady',
  forecast: [...Array(59).fill({ value: 1 }), { value: 100, lower: 97, upper: 104 }],
  modelBasis: { priceDate: '2026-12-24', lastClose: 100, source: 'yahoo', quality: 'ok' },
  conviction: { score: 0.2, label: 'Buy', normalizedWeights: normalizeEnsembleWeights() },
  directional: { probUp: 0.6 },
});

beforeEach(() => {
  vi.clearAllMocks();
  computeSignals.mockResolvedValue(payload());
  isForecastRecordingConfigured.mockReturnValue(true);
  logForecastSnapshot.mockResolvedValue(true);
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected external request'));
  vi.spyOn(supabaseAdmin.auth, 'getUser').mockImplementation(async (token) => (token === 'valid-token'
    ? { data: { user: { id: 'user-1' } }, error: null }
    : { data: { user: null }, error: { name: 'AuthApiError', status: 403, code: 'bad_jwt', message: 'invalid JWT' } }));
});
afterEach(() => vi.restoreAllMocks());

const signedIn = (query) => request(app).get(`/api/analytics/insights${query}`).set('Authorization', 'Bearer valid-token');

describe('insights recording visibility', () => {
  it('reports a successful forecast write separately from the daily rating archive', async () => {
    const response = await signedIn('?symbol=AAPL');
    expect(response.status).toBe(200);
    expect(response.body.recording).toEqual({
      forecast: { status: 'saved', mode: 'replaces_same_day_model' },
      rating: { status: 'not_recorded_by_this_request', mode: 'daily_summary_first_observation' },
    });
    expect(logForecastSnapshot).toHaveBeenCalledOnce();
  });
  it.each(['1d&interval=5m', '5y&interval=1wk', '1y&interval=1d'])('saves the same forecast whatever the chart shows: range=%s', async (range) => {
    // The chart's own bars may be of another size, thin or from another source.
    computeSignals.mockResolvedValue({ ...payload(), latestClose: 77, dataSource: 'twelvedata', research: { quality: { status: 'partial' } } });
    const response = await signedIn(`?symbol=AAPL&range=${range}`);
    expect(response.body.recording.forecast.status).toBe('saved');
    expect(logForecastSnapshot.mock.calls).toEqual([[{
      symbol: 'AAPL', priceDate: '2026-12-24', lastClose: 100, forecastModel: 'steady', base: 100, lower: 97, upper: 104,
      convictionScore: 0.2, convictionLabel: 'Buy', probUp: 0.6,
    }]]);
  });
  it('keeps a score made with someone\'s own weights out of the shared record', async () => {
    computeSignals.mockResolvedValue({ ...payload(), conviction: { score: 1, label: 'Strong Buy', normalizedWeights: normalizeEnsembleWeights({ sma: 1, rsi: 0 }) } });
    expect((await signedIn('?symbol=AAPL')).body.recording.forecast.status).toBe('saved');
    const [saved] = logForecastSnapshot.mock.calls[0];
    expect(saved).toMatchObject({ base: 100, probUp: 0.6 });
    expect([saved.convictionScore, saved.convictionLabel]).toEqual([undefined, undefined]);
  });
  it.each([['no token', null], ['an invalid token', 'Bearer made-up']])('records nothing for a visitor with %s', async (_label, header) => {
    const pending = request(app).get('/api/analytics/insights?symbol=AAPL');
    const response = await (header ? pending.set('Authorization', header) : pending);
    expect(response.status).toBe(200);
    expect(response.body.latestClose).toBe(100);
    expect(response.body.recording.forecast.status).toBe('sign_in_required');
    expect(logForecastSnapshot).not.toHaveBeenCalled();
  });
  it.each([
    ['cannot be reached', async () => ({ data: { user: null }, error: { name: 'AuthRetryableFetchError', status: 0, message: 'fetch failed' } })],
    ['answers with a server error', async () => ({ data: { user: null }, error: { name: 'AuthApiError', status: 500, message: 'secret detail' } })],
    ['asks to slow down', async () => ({ data: { user: null }, error: { name: 'AuthApiError', status: 429, code: 'over_request_rate_limit', message: 'secret detail' } })],
    ['answers with something unreadable', async () => ({ data: { user: null }, error: { name: 'AuthUnknownError', message: 'secret detail' } })],
    ['throws', async () => { throw new Error('secret detail'); }],
  ])('still shows the figures, and does not ask to sign in, when the sign-in service %s', async (_label, getUser) => {
    supabaseAdmin.auth.getUser.mockImplementation(getUser);
    const response = await signedIn('?symbol=AAPL');
    expect(response.status).toBe(200);
    expect(response.body.latestClose).toBe(100);
    expect(response.body.recording.forecast.status).toBe('auth_unavailable');
    expect(logForecastSnapshot).not.toHaveBeenCalled();
    expect(response.text).not.toContain('secret detail');
  });
  it('does not present a best-effort write failure as a saved record', async () => {
    logForecastSnapshot.mockResolvedValue(false);
    const response = await signedIn('?symbol=AAPL');
    expect(response.status).toBe(200);
    expect(response.body.recording.forecast.status).toBe('failed');
    expect(response.body.latestClose).toBe(100);
  });
  it('makes missing database configuration explicit without attempting a write', async () => {
    isForecastRecordingConfigured.mockReturnValue(false);
    const response = await signedIn('?symbol=AAPL');
    expect(response.body.recording.forecast.status).toBe('not_configured');
    expect(logForecastSnapshot).not.toHaveBeenCalled();
  });
  it.each([
    ['prices from the backup source', { modelBasis: { ...payload().modelBasis, source: 'twelvedata' } }],
    ['a year with gaps', { modelBasis: { ...payload().modelBasis, quality: 'partial' } }],
    ['too little history for a forecast', { forecast: [] }],
    ['a forecast of another length', { forecast: payload().forecast.slice(-20) }],
  ])('does not save %s, and says so', async (_label, changes) => {
    computeSignals.mockResolvedValue({ ...payload(), ...changes });
    const response = await signedIn('?symbol=AAPL');
    expect(response.body.recording.forecast.status).toBe('not_eligible');
    expect(logForecastSnapshot).not.toHaveBeenCalled();
  });
});
