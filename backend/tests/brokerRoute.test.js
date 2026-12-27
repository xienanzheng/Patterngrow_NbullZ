import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

// Orders are limited per user, so every request is somebody else's.
let users = 0;
function authenticate() {
  vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({
    data: { user: { id: `user-${users += 1}` } },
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

const SERVER_ERROR = { error: 'Something went wrong on the server. Please try again.' };
beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('requests that are not what the page sends', () => {
  const send = (method, path, body) => request(app)[method](`/api/broker${path}`).set('Authorization', 'Bearer fake-token').send(body);

  it.each([
    [{ keyId: 1, secretKey: 'x' }], [{ keyId: 'x', secretKey: { a: 1 } }], [{ keyId: ['x'], secretKey: 'x' }],
    [{ keyId: ' ', secretKey: 'x' }], [{ keyId: 'a\nb', secretKey: 'x' }], [{ keyId: 'x', secretKey: 'x', isPaper: null }], [[]],
  ])('answers 400 to the connection %j', async (body) => {
    authenticate();
    vi.spyOn(globalThis, 'fetch');
    expect((await send('put', '/connect', body)).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [{ symbol: 42 }], [{ symbol: ['AAPL'] }], [{ symbol: { a: 1 } }], [{ symbol: '' }], [{ symbol: 'A B' }], [{ symbol: 'A'.repeat(21) }],
    [{ side: ['buy'] }], [{ side: 'short' }],
    [{ qty: null }], [{ qty: true }], [{ qty: [5] }], [{ qty: '' }], [{ qty: ' ' }], [{ qty: 'ten' }], [{ qty: 0 }], [{ qty: -1 }], [{ qty: 1e-10 }],
    [{ qty: 1e21 }], [{ qty: 'Infinity' }],
  ])('answers 400 to an order with %j', async (change) => {
    authenticate();
    vi.spyOn(globalThis, 'fetch');
    const res = await send('post', '/order', { symbol: 'AAPL', side: 'buy', qty: 1, ...change });
    expect(res.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('broker connection persistence errors', () => {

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
    expect(res.body).toEqual(SERVER_ERROR); // the detail is only logged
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
    expect(res.body).toEqual(SERVER_ERROR);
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

  it('says that Alpaca could not be reached, not what the network said', async () => {
    const res = await load({ account: new TypeError('fetch failed'), positions: ok([]), orders: ok([]) });
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'Alpaca could not be reached. Please try again.' });
  });

  it('gives every request to Alpaca a time limit', async () => {
    await load({ account: ok(account), positions: ok([]), orders: ok([]) });
    expect(fetch.mock.calls).toHaveLength(3);
    for (const [, { signal }] of fetch.mock.calls) expect(signal).toBeInstanceOf(AbortSignal);
  });
});

describe('POST /api/broker/order when Alpaca answers', () => {
  const answers = (status, body) => new Response(body, { status });
  const place = async (answer, change = {}) => {
    authenticate();
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue(connectionQuery({
      data: { key_id: 'test-id', secret_key: 'test-value', is_paper: true, broker: 'alpaca' }, error: null,
    }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    });
    return request(app).post('/api/broker/order').set('Authorization', 'Bearer fake-token')
      .send({ symbol: 'aapl', side: 'buy', qty: 2, ...change });
  };
  const UNKNOWN = 'Alpaca did not confirm this order. It may have been placed, so check your recent orders before you send it again.';

  it('passes on an order it took', async () => {
    const res = await place(answers(200, '{"id":"o1","status":"accepted"}'));
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ order: { id: 'o1', status: 'accepted' } });
    const [url, { method, body }] = fetch.mock.calls[0];
    expect([method, url]).toEqual(['POST', 'https://paper-api.alpaca.markets/v2/orders']);
    expect(JSON.parse(body)).toEqual({ symbol: 'AAPL', qty: '2', side: 'buy', type: 'market', time_in_force: 'day' });
  });

  it.each([
    [403, '{"message":"insufficient buying power"}', 'insufficient buying power'],
    [422, '{"code":42210000}', 'Order rejected by Alpaca.'],
    [429, '<html>Too many requests</html>', 'Order rejected by Alpaca.'],
  ])('calls a %i a refusal', async (status, body, error) => {
    const res = await place(answers(status, body));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error });
  });

  it.each([
    ['a 500 with a message', 500, '{"message":"internal server error"}'],
    ['a 504 page from a gateway', 504, '<html>Gateway timeout</html>'],
    ['a success that is cut off', 200, '{"id":"o1","sta'],
    ['a success without a body', 200, ''],
  ])('does not call %s a refusal, because the order may exist', async (_label, status, body) => {
    const res = await place(answers(status, body));
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: UNKNOWN });
    expect(fetch).toHaveBeenCalledTimes(1); // never sent a second time
  });

  it.each([
    ['a lost connection', new TypeError('fetch failed')],
    ['no answer in time', new DOMException('The operation was aborted due to timeout', 'TimeoutError')],
  ])('does not call %s a refusal, because the order may exist', async (_label, error) => {
    const res = await place(error);
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: UNKNOWN });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it.each([[1e-7, '0.0000001'], ['0.5', '0.5'], [10, '10'], [1500000, '1500000']])('writes a quantity of %s as %s', async (qty, sent) => {
    await place(answers(200, '{"id":"o1"}'), { qty });
    expect(JSON.parse(fetch.mock.calls[0][1].body).qty).toBe(sent);
  });
});
