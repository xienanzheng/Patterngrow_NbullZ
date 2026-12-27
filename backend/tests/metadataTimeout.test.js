import { createClient } from '@supabase/supabase-js';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../index.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

const json = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

/** A request that is only over when its caller gives up. */
const hang = (_url, { signal } = {}) => new Promise((_resolve, reject) => {
  signal?.addEventListener('abort', () => reject(signal.reason));
});

describe('GET /insights while the company table hangs', () => {
  let database;

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The real client over a database that answers the way each test says.
    const client = createClient('https://test-project.supabase.co', 'test-service-key', {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: (url, init) => database(url, init) },
    });
    vi.spyOn(supabaseAdmin, 'from').mockImplementation((table) => client.from(table));
    // Five seconds pass in 20 ms.
    const { timeout } = AbortSignal;
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => timeout.call(AbortSignal, ms === 5_000 ? 20 : ms));

    const lastOpen = Date.parse('2026-12-23T14:30:00Z') / 1000;
    const closes = Array.from({ length: 250 }, (_, i) => 100 + i);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
      const { pathname } = new URL(target);
      if (pathname.includes('/quoteSummary/')) {
        return json({ quoteSummary: { result: [{ price: { longName: 'From Yahoo' }, summaryProfile: { sector: 'Technology' } }] } });
      }
      if (!pathname.includes('/chart/')) throw new Error('No network in tests');
      return json({ chart: { result: [{
        timestamp: closes.map((_, i) => lastOpen - (closes.length - 1 - i) * 86_400),
        meta: { currency: 'USD', exchangeTimezoneName: 'America/New_York' },
        indicators: { quote: [{ open: closes, close: closes, high: closes, low: closes, volume: closes.map(() => 1000) }] },
      }] } });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const insights = () => request(app).get('/api/analytics/insights?symbol=AAPL');

  it('answers with the built-in company list when the read hangs', async () => {
    database = vi.fn(hang);
    const res = await insights();
    expect(res.status).toBe(200);
    expect(res.body.history.length).toBeGreaterThan(0);
    expect(res.body.metadata).toMatchObject({ symbol: 'AAPL', name: 'Apple Inc.' });
    expect(database).toHaveBeenCalledTimes(1);
  });

  it('gives what Yahoo knows about a stock that is not in the table, and saves nothing for a visitor', async () => {
    database = vi.fn(async () => json([]));
    const res = await insights();
    expect(res.body.metadata).toMatchObject({ symbol: 'AAPL', name: 'From Yahoo', sector: 'Technology' });
    expect(database.mock.calls.map(([, { method }]) => method)).toEqual(['GET']);
  });

  it('still gives the stored row when the table answers', async () => {
    database = vi.fn(async () => json([{ symbol: 'AAPL', name: 'Stored name' }]));
    expect((await insights()).body.metadata).toEqual({ symbol: 'AAPL', name: 'Stored name' });
  });
});
