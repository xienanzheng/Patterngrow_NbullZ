import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

describe('preferences route', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('serves the frontend contract at GET /api/user/preferences', async () => {
    vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({
      data: { user: { id: 'user-1' } },
      error: null,
    });
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: null, error: { code: 'PGRST116' } }),
        }),
      }),
    });

    const res = await request(app)
      .get('/api/user/preferences')
      .set('Authorization', 'Bearer fake-token');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ preferences: null });
  });

  it('serves the frontend contract at PUT /api/user/preferences', async () => {
    vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({
      data: { user: { id: 'user-1' } },
      error: null,
    });
    const single = vi.fn().mockResolvedValue({
      data: {
        last_symbol: 'MSFT',
        last_range: '1y',
        selected_indicators: ['sma'],
        forecast_model: 'steady',
        initial_capital: 25_000,
      },
      error: null,
    });
    const upsert = vi.fn().mockReturnValue({
      select: () => ({ single }),
    });
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue({ upsert });

    const res = await request(app)
      .put('/api/user/preferences')
      .set('Authorization', 'Bearer fake-token')
      .send({ lastSymbol: 'msft', forecastModel: 'drift', initialCapital: 25_000 });

    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      user_id: 'user-1',
      last_symbol: 'MSFT',
      forecast_model: 'steady',
      initial_capital: 25_000,
    }), { onConflict: 'user_id' });
    expect(res.body.preferences.last_symbol).toBe('MSFT');
  });

  it('saves a long ticker whole, and nothing that cannot be one', async () => {
    vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
    const upsert = vi.fn(() => ({ select: () => ({ single: async () => ({ data: {}, error: null }) }) }));
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue({ upsert });
    const saved = [];
    for (const lastSymbol of [' brk.b ', '0p0000abcd.to', 'not a ticker', 'A'.repeat(21), 7]) {
      await request(app).put('/api/user/preferences').set('Authorization', 'Bearer fake-token').send({ lastSymbol });
      saved.push(upsert.mock.lastCall[0].last_symbol);
    }
    expect(saved).toEqual(['BRK-B', '0P0000ABCD.TO', undefined, undefined, undefined]);
  });

  it.each([...['drift', 'ar', 'montecarlo', 'simple', 'arima', 'holt', 'prophet', 'steady'].map((name) => [name, 'steady']), [null, null]])(
    'reads a saved forecast model of %s as %s', async (saved, shown) => {
      vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
      vi.spyOn(supabaseAdmin, 'from').mockReturnValue({
        select: () => ({ eq: () => ({ single: async () => ({
          data: { last_symbol: 'MSFT', forecast_model: saved }, error: null,
        }) }) }),
      });
      const res = await request(app).get('/api/user/preferences').set('Authorization', 'Bearer fake-token');
      expect(res.body.preferences).toEqual({ last_symbol: 'MSFT', forecast_model: shown });
    },
  );

  it('saves a retired model as the one there is now and ignores an unknown one', async () => {
    vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
    const upsert = vi.fn(() => ({ select: () => ({ single: async () => ({ data: {}, error: null }) }) }));
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue({ upsert });
    for (const forecastModel of ['holt', 'lstm']) {
      await request(app).put('/api/user/preferences').set('Authorization', 'Bearer fake-token').send({ forecastModel });
    }
    expect(upsert.mock.calls[0][0].forecast_model).toBe('steady');
    expect(upsert.mock.calls[1][0]).not.toHaveProperty('forecast_model');
  });
});
