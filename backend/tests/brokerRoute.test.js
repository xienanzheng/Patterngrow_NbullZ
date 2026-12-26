import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

function authenticate() {
  vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({
    data: { user: { id: 'user-1' } },
    error: null,
  });
}

function connectionQuery(result) {
  return {
    select: () => ({
      eq: () => ({
        eq: () => ({
          single: async () => result,
        }),
      }),
    }),
  };
}

describe('broker connection persistence errors', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('treats a missing connection as disconnected', async () => {
    authenticate();
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue(connectionQuery({
      data: null,
      error: { code: 'PGRST116', message: 'No rows' },
    }));

    const res = await request(app)
      .get('/api/broker/connect')
      .set('Authorization', 'Bearer fake-token');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ connected: false });
  });

  it('does not hide database failures as a disconnected account', async () => {
    authenticate();
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue(connectionQuery({
      data: null,
      error: { code: 'XX000', message: 'database unavailable' },
    }));

    const res = await request(app)
      .get('/api/broker/connect')
      .set('Authorization', 'Bearer fake-token');

    expect(res.status).toBe(500);
    expect(res.body.error).toBe('database unavailable');
  });

  it('does not report disconnect success when credential deletion fails', async () => {
    authenticate();
    const brokerEq = vi.fn().mockResolvedValue({ error: { message: 'delete failed' } });
    const userEq = vi.fn().mockReturnValue({ eq: brokerEq });
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue({
      delete: () => ({ eq: userEq }),
    });

    const res = await request(app)
      .delete('/api/broker/connect')
      .set('Authorization', 'Bearer fake-token');

    expect(res.status).toBe(500);
    expect(res.body.error).toBe('delete failed');
  });
});

describe('GET /api/broker/portfolio when Alpaca fails (BT-E15)', () => {
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const failed = (status) => ({ ok: false, status, json: async () => { throw new SyntaxError('not JSON'); } });
  const account = { equity: '10250.50' };
  const load = async (answers) => {
    authenticate();
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue(connectionQuery({
      data: { key_id: 'test-id', secret_key: 'test-value', is_paper: true, broker: 'alpaca' }, error: null,
    }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const answer = answers[/\/v2\/(\w+)/.exec(url)[1]];
      if (answer instanceof Error) throw answer;
      return answer;
    });
    return request(app).get('/api/broker/portfolio').set('Authorization', 'Bearer fake-token');
  };

  beforeEach(() => vi.restoreAllMocks());

  it('returns empty lists only when Alpaca says they are empty', async () => {
    const res = await load({ account: ok(account), positions: ok([]), orders: ok([{ id: 'o1' }]) });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ account, positions: [], orders: [{ id: 'o1' }], isPaper: true, errors: {} });
  });

  it('reports the part that failed and keeps the rest', async () => {
    const res = await load({ account: ok(account), positions: failed(403), orders: ok([]) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ account, positions: null, orders: [] });
    expect(res.body.errors).toEqual({ positions: 'Could not load positions from Alpaca.' });
  });

  it('treats a lost connection or an unexpected answer the same way', async () => {
    const res = await load({ account: ok(account), positions: new TypeError('fetch failed'), orders: ok({ message: 'busy' }) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ positions: null, orders: null });
    expect(res.body.errors).toEqual({
      positions: 'Could not load positions from Alpaca.', orders: 'Could not load orders from Alpaca.',
    });
  });

  it('still fails as a whole when the account cannot be read', async () => {
    const res = await load({ account: failed(500), positions: ok([]), orders: ok([]) });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Alpaca account fetch failed.');
  });
});
