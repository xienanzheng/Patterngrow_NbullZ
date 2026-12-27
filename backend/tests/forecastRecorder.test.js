import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { from, upsert, abortSignal } = vi.hoisted(() => ({ from: vi.fn(), upsert: vi.fn(), abortSignal: vi.fn() }));
vi.mock('../utils/supabaseClient.js', () => ({ supabaseAdmin: { from } }));
const { logForecastSnapshot } = await import('../utils/accountability.js');

beforeEach(() => {
  vi.clearAllMocks();
  from.mockReturnValue({ upsert });
  upsert.mockReturnValue({ abortSignal });
  abortSignal.mockResolvedValue({ error: null });
});
afterEach(() => vi.restoreAllMocks());

describe('forecast recorder', () => {
  it('saves one row per symbol, model and price date, within five seconds', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    expect(await logForecastSnapshot({
      symbol: 'AAPL', priceDate: '2026-12-24', lastClose: 100, forecastModel: 'steady', base: 100, lower: 90, upper: 113,
    })).toBe(true);
    expect(from).toHaveBeenCalledWith('forecast_log');
    const [row, options] = upsert.mock.calls[0];
    // The database keeps a score already saved for the day when none is sent.
    expect(JSON.parse(JSON.stringify(row))).toEqual({
      symbol: 'AAPL', snapshot_date: '2026-12-24', last_close: 100, forecast_model: 'steady', horizon: 60, base: 100, lower: 90, upper: 113,
    });
    expect(options).toEqual({ onConflict: 'symbol,snapshot_date,forecast_model' });
    expect(timeout).toHaveBeenCalledWith(5_000);
    expect(abortSignal.mock.calls[0][0]).toBeInstanceOf(AbortSignal);
  });
  it('leaves the old column for the chance of a rise empty', async () => {
    await logForecastSnapshot({ symbol: 'AAPL', probUp: 0.6 });
    expect(upsert.mock.calls[0][0]).not.toHaveProperty('prob_up');
  });
  it('returns false and redacts database failure details', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    abortSignal.mockResolvedValue({ error: new Error('https://private.invalid?api_key=secret-value') });
    expect(await logForecastSnapshot({ symbol: 'AAPL' })).toBe(false);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-value');
  });
});
