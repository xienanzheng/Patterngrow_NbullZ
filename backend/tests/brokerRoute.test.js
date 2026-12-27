import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { saveConnection } from '../brokers/connections.js';
import { BrokerError } from '../brokers/errors.js';
import { adapters } from '../brokers/index.js';
import app from '../index.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { brokerTables, namesOneUser } from './brokerTables.js';

const KEYS = { keyId: 'test-key-id-0000000001', secretKey: 'test-secret-value-0000000000000000000001' };
const PAPER_API = 'https://paper-api.alpaca.markets';
const LIVE_API = 'https://api.alpaca.markets';
const SERVER_ERROR = { error: 'Something went wrong on the server. Please try again.' };
const ALPACA = {
  id: 'alpaca', name: 'Alpaca', kind: 'keys',
  fields: [{ name: 'keyId', label: 'Key ID', secret: false }, { name: 'secretKey', label: 'Secret key', secret: true }],
};
const ACCOUNT = { id: 'acc-1', account_number: 'PA3TEST1234', status: 'ACTIVE', currency: 'USD', equity: '10250.50', cash: '250.5', buying_power: '500' };
const PAPER_ACCOUNT = {
  broker: 'alpaca', id: 'acc-1', name: 'Practice account', institution: 'Alpaca', lastDigits: '1234', currency: 'USD',
  totalValue: 10250.5, cash: 250.5, buyingPower: 500, isPaper: true, canTrade: true, reason: null,
};
const POSITION = { symbol: 'AAPL', name: null, quantity: 3, averageCost: 190, price: 200, value: 600, gain: 30, gainPercent: 5, currency: 'USD' };
const FAKE_ACCOUNT = { ...PAPER_ACCOUNT, id: 'fake-1', name: 'Fake account', institution: 'Fake', isPaper: false };
delete FAKE_ACCOUNT.broker;
const ORDER = { broker: 'alpaca', accountId: 'acc-1', symbol: 'AAPL', side: 'buy', quantity: '2', type: 'limit', limitPrice: '190.5' };

let users = 0;
let userId; // somebody else in each test, because requests are limited per user
let db;
let fake; // a second broker, for real accounts
let answers; // what Alpaca gives at each path

const json = (body, status = 200) => () => new Response(JSON.stringify(body), { status });
const send = (method, path, body) => request(app)[method](`/api/broker${path}`).set('Authorization', 'Bearer test-token').send(body);
const connect = (broker, isPaper) => saveConnection(userId, broker, { credentials: KEYS, isPaper, label: null });
const connectAlpaca = () => connect('alpaca', true);
const connectBoth = async () => {
  vi.stubEnv('BROKER_OWNER_IDS', userId);
  await connectAlpaca();
  await connect('fake', false);
};
/** No answer may hold a credential or what only the server needs. */
const isClean = (text) => expect(text).not.toMatch(/test-key|test-secret|test-ref|sealed|"ref"|"credentials"|v1\./);

beforeEach(() => {
  users += 1;
  userId = `broker-user-${users}`;
  vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  for (const name of ['BROKER_OWNER_IDS', 'LIVE_ORDERS', 'ORDER_MAX_USD', 'ORDER_DAILY_MAX_USD']) vi.stubEnv(name, '');
  db = brokerTables();
  vi.spyOn(supabaseAdmin, 'from').mockImplementation(db.from);
  vi.spyOn(supabaseAdmin.auth, 'getUser').mockImplementation(async () => ({ data: { user: { id: userId } }, error: null }));
  for (const method of ['warn', 'error']) vi.spyOn(console, method).mockImplementation(() => {});
  answers = {
    '/v2/account': json(ACCOUNT),
    '/v2/positions': json([{ symbol: 'AAPL', qty: '3', avg_entry_price: '190', current_price: '200', market_value: '600', unrealized_pl: '30', unrealized_plpc: '0.05' }]),
    '/v2/orders': json([]),
    '/v2/assets/AAPL': json({ symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', tradable: true }),
    '/v2/stocks/AAPL/trades/latest': json({ trade: { p: 191, t: new Date().toISOString() } }),
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const answer = answers[new URL(url).pathname];
    if (!answer) throw new Error(`No answer for ${url}`);
    return answer();
  });
  fake = {
    id: 'fake', name: 'Fake', kind: 'keys', fields: [{ name: 'token', label: 'Token', secret: true }],
    verify: vi.fn(async () => ({ isPaper: false, label: 'Mine' })),
    listAccounts: vi.fn(async () => [FAKE_ACCOUNT]),
    listPositions: vi.fn(async () => [{ ...POSITION, symbol: 'BRK-B' }]),
    listOrders: vi.fn(async () => []),
    cancel: vi.fn(async () => {}),
  };
  adapters.push(fake);
});
afterEach(() => {
  adapters.pop();
  expect(db.calls.filter((call) => !namesOneUser(call))).toEqual([]);
  isClean(JSON.stringify([console.warn.mock.calls, console.error.mock.calls]));
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('every route', () => {
  it.each([
    ['get', '/connections'], ['put', '/connections/alpaca'], ['delete', '/connections/alpaca'], ['get', '/accounts'], ['get', '/accounts/alpaca/acc-1'],
    ['get', '/holdings'], ['post', '/orders/preview'], ['post', '/orders/o-1/confirm'], ['get', '/orders/o-1'], ['get', '/orders'],
    ['post', '/accounts/alpaca/acc-1/orders/o-1/cancel'],
  ])('%s %s needs a sign-in', async (method, path) => {
    const res = await request(app)[method](`/api/broker${path}`).send(method === 'get' ? undefined : {});
    expect(res.status).toBe(401);
    expect(supabaseAdmin.from).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['put', '/connections/other', { credentials: {} }], ['delete', '/connections/other'], ['get', '/accounts/other/acc-1'],
    ['post', '/orders/preview', { ...ORDER, broker: 'other' }], ['post', '/accounts/other/acc-1/orders/o-1/cancel'],
  ])('%s %s answers 404 to a broker this site does not know', async (method, path, body) => {
    const res = await send(method, path, body);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'This site does not connect to that broker.', code: 'NOT_FOUND' });
  });

  it('gives nothing away when the database fails', async () => {
    db.fail = () => ({ code: 'XX000', message: 'secret-host unavailable' });
    for (const [method, path] of [['get', '/connections'], ['delete', '/connections/alpaca'], ['get', '/accounts'], ['get', '/holdings'], ['get', '/orders']]) {
      const res = await send(method, path);
      expect([path, res.status, res.body]).toEqual([path, 500, SERVER_ERROR]);
    }
  });
});

describe('GET /connections', () => {
  it('offers practice accounts at Alpaca to everybody', async () => {
    const res = await send('get', '/connections');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ready: true, realAccounts: false, liveOrders: false, userId, limits: { perOrder: 1000, perDay: 3000, spent: 0 },
      connections: [], brokers: [{ ...ALPACA, paperOnly: true }],
    });
  });

  it('offers every broker to a listed user', async () => {
    await connectBoth();
    vi.stubEnv('LIVE_ORDERS', 'on');
    vi.stubEnv('ORDER_MAX_USD', '500');
    db.rows.broker_orders = [{ id: 'o-1', user_id: userId, is_paper: false, status: 'sent', value: 199, confirmed_at: new Date().toISOString() }];
    const res = await send('get', '/connections');
    expect(res.body).toEqual({
      ready: true, realAccounts: true, liveOrders: true, userId, limits: { perOrder: 500, perDay: 3000, spent: 199 },
      connections: [
        { broker: 'alpaca', isPaper: true, label: null, connectedAt: expect.any(String), needsSignIn: false },
        { broker: 'fake', isPaper: false, label: null, connectedAt: expect.any(String), needsSignIn: false },
      ],
      brokers: [{ ...ALPACA, paperOnly: false }, { id: 'fake', name: 'Fake', kind: 'keys', fields: fake.fields, paperOnly: false }],
    });
    isClean(res.text);
  });

  it('is not ready without an encryption key, and before the SQL has been run', async () => {
    vi.stubEnv('BROKER_ENCRYPTION_KEY', '');
    expect((await send('get', '/connections')).body).toMatchObject({ ready: false, limits: { spent: 0 } });
    vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
    db.fail = ({ table }) => (table === 'broker_orders' ? { code: 'PGRST205', message: 'no table' } : null);
    const res = await send('get', '/connections');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ready: false, limits: { spent: null } });
  });
});

describe('PUT /connections/:broker', () => {
  const put = (credentials, broker = 'alpaca') => send('put', `/connections/${broker}`, { credentials });

  it('checks the keys at Alpaca and stores them sealed', async () => {
    const res = await put({ keyId: ` ${KEYS.keyId} `, secretKey: `${KEYS.secretKey}\n`, extra: 'x' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ connection: { broker: 'alpaca', isPaper: true, label: 'Practice account', connectedAt: expect.any(String), needsSignIn: false } });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${PAPER_API}/v2/account`]);
    expect(db.rows.broker_connections).toEqual([expect.objectContaining({
      user_id: userId, broker: 'alpaca', is_paper: true, credentials: expect.stringMatching(/^v1\./), key_id: null, secret_key: null,
    })]);
    expect((await send('get', '/accounts')).body.accounts).toEqual([PAPER_ACCOUNT]); // and they open again
  });

  it.each([
    [undefined], [null], ['x'], [[]], [{}], [{ keyId: 'x' }], [{ keyId: 1, secretKey: 'x' }], [{ keyId: 'x', secretKey: { a: 1 } }], [{ keyId: ' ', secretKey: 'x' }],
    [{ keyId: 'a\nb', secretKey: 'x' }], [{ keyId: 'ключ', secretKey: 'x' }],
  ])('answers 400 to %j', async (credentials) => {
    const res = await put(credentials);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Alpaca needs each of these, without spaces: Key ID, Secret key.', code: 'BAD_REQUEST' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('passes on that the keys do not work', async () => {
    answers['/v2/account'] = json({ message: 'unauthorized.' }, 401);
    const res = await put(KEYS);
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: 'Alpaca did not accept these keys. Check the key ID and the secret key.', code: 'REFUSED' });
    expect(db.rows.broker_connections).toEqual([]);
  });

  it('stores live keys only for a user who may use real accounts', async () => {
    fetch.mockImplementation(async (url) => (url.startsWith(LIVE_API) ? json(ACCOUNT)() : json({}, 401)()));
    const res = await put(KEYS);
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: 'Your sign-in can only use practice accounts on this site.', code: 'REFUSED' });
    expect(db.rows.broker_connections).toEqual([]);
    vi.stubEnv('BROKER_OWNER_IDS', userId);
    expect((await put(KEYS)).body.connection).toMatchObject({ isPaper: false, label: 'Real account' });
  });

  it('connects another broker only for such a user', async () => {
    expect((await put({ token: 'x' }, 'fake')).status).toBe(422);
    expect(fake.verify).not.toHaveBeenCalled();
    vi.stubEnv('BROKER_OWNER_IDS', userId);
    expect((await put({ token: 'x' }, 'fake')).body.connection).toMatchObject({ broker: 'fake', label: 'Mine' });
    expect(fake.verify).toHaveBeenCalledExactlyOnceWith({ token: 'x' });
  });

  it('says that it is not set up without an encryption key, and sends the keys nowhere', async () => {
    vi.stubEnv('BROKER_ENCRYPTION_KEY', '');
    const res = await put(KEYS);
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'Broker connections are not set up on this site yet.', code: 'NOT_SET_UP' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('DELETE /connections/:broker', () => {
  it('removes this connection only', async () => {
    await connectBoth();
    vi.stubEnv('BROKER_OWNER_IDS', ''); // a user who was listed can still take the credentials back
    const res = await send('delete', '/connections/fake');
    expect([res.status, res.text]).toEqual([204, '']);
    expect(db.rows.broker_connections.map((row) => row.broker)).toEqual(['alpaca']);
  });
});

describe('GET /accounts', () => {
  it('has the accounts at every broker', async () => {
    await connectBoth();
    const res = await send('get', '/accounts');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ accounts: [PAPER_ACCOUNT, { broker: 'fake', ...FAKE_ACCOUNT }], problems: [] });
    isClean(res.text);
  });

  it.each([
    ['cannot be reached', new BrokerError('UNREACHABLE'), 'UNREACHABLE', 'The broker could not be reached. Please try again.'],
    ['needs a new sign-in', new BrokerError('SIGN_IN_AGAIN'), 'SIGN_IN_AGAIN', 'The saved sign-in for this broker no longer works. Please connect it again.'],
    ['fails in a way nobody thought of', new TypeError('x is undefined'), 'UNREACHABLE', 'The broker could not be reached. Please try again.'],
  ])('keeps the others when one %s', async (_name, error, code, message) => {
    await connectBoth();
    fake.listAccounts.mockRejectedValue(error);
    const res = await send('get', '/accounts');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ accounts: [PAPER_ACCOUNT], problems: [{ broker: 'fake', code, message }] });
    expect((await send('get', '/connections')).body.connections.map((one) => one.needsSignIn)).toEqual([false, code === 'SIGN_IN_AGAIN']);
  });

  it('asks to connect again when the encryption key has changed', async () => {
    await connectAlpaca();
    vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 2).toString('base64'));
    expect((await send('get', '/accounts')).body).toEqual({ accounts: [], problems: [expect.objectContaining({ broker: 'alpaca', code: 'SIGN_IN_AGAIN' })] });
    expect(db.rows.broker_connections[0].needs_sign_in).toBe(false); // the old key would open it again
  });

  it('logs what was behind a failure of the broker', async () => {
    await connectBoth();
    fake.listAccounts.mockRejectedValue(new BrokerError('UNREACHABLE', undefined, { cause: new TypeError(`fetch failed: ${KEYS.secretKey}`) }));
    await send('get', '/accounts');
    expect(console.warn.mock.calls).toEqual([['Broker error UNREACHABLE:', 'TypeError']]);
  });

  it('does not open a real account for a user who is not listed any more', async () => {
    await connectBoth();
    vi.stubEnv('BROKER_OWNER_IDS', '');
    const res = await send('get', '/accounts');
    expect(res.body).toEqual({
      accounts: [PAPER_ACCOUNT], problems: [{ broker: 'fake', code: 'REFUSED', message: 'Your sign-in can only use practice accounts on this site.' }],
    });
    expect(fake.listAccounts).not.toHaveBeenCalled();
  });

  it('still shows an Alpaca account connected before any of this was set up', async () => {
    vi.stubEnv('BROKER_ENCRYPTION_KEY', '');
    db.rows.broker_connections = [{ id: 'row-1', user_id: userId, broker: 'alpaca', key_id: KEYS.keyId, secret_key: KEYS.secretKey, is_paper: true }];
    db.fail = ({ table }) => (table === 'broker_orders' ? { code: 'PGRST205', message: 'no table' } : null);
    expect((await send('get', '/accounts')).body).toEqual({ accounts: [PAPER_ACCOUNT], problems: [] });
    expect((await send('get', '/holdings')).body.positions).toEqual([{ broker: 'alpaca', accountId: 'acc-1', ...POSITION }]);
    for (const [method, path, body] of [['post', '/orders/preview', ORDER], ['get', '/orders']]) {
      const res = await send(method, path, body);
      expect([res.status, res.body.code]).toEqual([503, 'NOT_SET_UP']);
    }
  });
});

describe('GET /accounts/:broker/:accountId', () => {
  it('has the positions and the orders', async () => {
    await connectAlpaca();
    const res = await send('get', '/accounts/alpaca/acc-1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ positions: [POSITION], orders: [], problems: [] });
  });

  it('has null for a list the broker did not deliver, which is not an empty one', async () => {
    await connectAlpaca();
    answers['/v2/orders'] = json({}, 500);
    const problem = { broker: 'alpaca', code: 'UNREACHABLE', message: 'The broker could not be reached. Please try again.' };
    expect((await send('get', '/accounts/alpaca/acc-1')).body).toEqual({ positions: [POSITION], orders: null, problems: [problem] });
    answers['/v2/positions'] = json({}, 500);
    expect((await send('get', '/accounts/alpaca/acc-1')).body).toEqual({ positions: null, orders: null, problems: [problem] });
  });

  it('answers 404 without a connection', async () => {
    const res = await send('get', '/accounts/alpaca/acc-1');
    expect([res.status, res.body]).toEqual([404, { error: 'Alpaca is not connected.', code: 'NOT_FOUND' }]);
  });
});

describe('GET /holdings', () => {
  it('has the positions of every account, and says whose they are', async () => {
    await connectBoth();
    const res = await send('get', '/holdings');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      accounts: [PAPER_ACCOUNT, { broker: 'fake', ...FAKE_ACCOUNT }],
      positions: [{ broker: 'alpaca', accountId: 'acc-1', ...POSITION }, { broker: 'fake', accountId: 'fake-1', ...POSITION, symbol: 'BRK-B' }],
      problems: [], asOf: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
    });
  });

  it('keeps what could be read', async () => {
    await connectBoth();
    fake.listPositions.mockRejectedValue(new BrokerError('RATE_LIMITED'));
    const res = await send('get', '/holdings');
    expect(res.status).toBe(200);
    expect(res.body.accounts).toHaveLength(2);
    expect(res.body.positions.map((position) => position.broker)).toEqual(['alpaca']);
    expect(res.body.problems).toEqual([{ broker: 'fake', code: 'RATE_LIMITED', message: 'The broker is getting too many requests. Please try again shortly.' }]);
  });
});

describe('orders', () => {
  it('go from a preview to a confirm, and are listed', async () => {
    await connectAlpaca();
    const previewed = await send('post', '/orders/preview', ORDER);
    expect(previewed.status).toBe(201);
    const { order } = previewed.body;
    expect(order).toMatchObject({ broker: 'alpaca', isPaper: true, symbol: 'AAPL', quantity: 2, limitPrice: 190.5, price: 191, value: 381, status: 'previewed', warnings: [] });
    expect((await send('get', '/orders')).body).toEqual({ orders: [] });

    answers['/v2/orders'] = json({ id: 'broker-order-1' });
    const confirmed = await send('post', `/orders/${order.id}/confirm`);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.order).toMatchObject({ id: order.id, status: 'sent', brokerOrderId: 'broker-order-1' });
    expect(await send('post', `/orders/${order.id}/confirm`)).toMatchObject({ status: 200, body: { order: { status: 'sent' } } });
    const placed = fetch.mock.calls.filter(([, { method }]) => method === 'POST');
    expect(placed.map(([url, { body }]) => [url, JSON.parse(body).client_order_id])).toEqual([[`${PAPER_API}/v2/orders`, order.id]]);

    const [one, all] = [await send('get', `/orders/${order.id}`), await send('get', '/orders')];
    expect(one.body.order).toMatchObject({ id: order.id, status: 'sent' });
    expect(all.body.orders).toEqual([one.body.order]);
    for (const res of [previewed, confirmed, one, all]) isClean(res.text);
  });

  it.each([[{ symbol: 'RY.TO' }], [{ quantity: 0 }], [{ side: 'short' }], [{ limitPrice: null }]])('answer 400 to %j, and Alpaca is not asked', async (change) => {
    await connectAlpaca();
    const res = await send('post', '/orders/preview', { ...ORDER, ...change });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: expect.stringMatching(/^(Enter|Choose) /), code: 'BAD_REQUEST' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('answer 410 to a preview that is over, and 404 to one of another user', async () => {
    await connectAlpaca();
    const { order } = (await send('post', '/orders/preview', ORDER)).body;
    db.rows.broker_orders[0].expires_at = new Date(Date.now() - 1).toISOString();
    const over = await send('post', `/orders/${order.id}/confirm`);
    expect([over.status, over.body]).toEqual([410, { error: 'This preview has expired, so nothing was sent. Please review the order again.', code: 'PREVIEW_EXPIRED' }]);
    userId = 'somebody-else';
    for (const [method, path] of [['post', '/confirm'], ['get', '']]) {
      const res = await send(method, `/orders/${order.id}${path}`);
      expect([res.status, res.body]).toEqual([404, { error: 'This order could not be found.', code: 'NOT_FOUND' }]);
    }
  });

  it('are cancelled at the broker', async () => {
    await connectBoth();
    const res = await send('post', '/accounts/fake/fake-1/orders/b-1/cancel');
    expect([res.status, res.text]).toEqual([204, '']);
    expect(fake.cancel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ credentials: KEYS }), 'fake-1', 'b-1');
    fake.cancel.mockRejectedValue(new BrokerError('REFUSED', 'The order is filled.'));
    const refused = await send('post', '/accounts/fake/fake-1/orders/b-1/cancel');
    expect([refused.status, refused.body]).toEqual([422, { error: 'The order is filled.', code: 'REFUSED' }]);
  });

  it('cannot all be cancelled at Alpaca by an ID that is a dot', async () => {
    await connectAlpaca();
    expect((await send('post', '/accounts/alpaca/acc-1/orders/%2E/cancel')).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('limits for one user in one minute', () => {
  it('are 20 previews and confirms together', async () => {
    const statuses = [];
    for (let i = 0; i < 21; i += 1) statuses.push((await send('post', i % 2 ? '/orders/preview' : '/orders/o-1/confirm', {})).status);
    expect(statuses).toEqual([...Array(20).fill(404), 429]);
    expect((await send('get', '/accounts')).status).toBe(200); // reading has a limit of its own
  });

  it('are 30 requests that read from a broker, check keys there or cancel an order', async () => {
    const requests = [
      ['get', '/accounts'], ['get', '/holdings'], ['get', '/accounts/other/acc-1'], ['put', '/connections/alpaca'], ['post', '/accounts/other/acc-1/orders/o-1/cancel'],
    ];
    const statuses = [];
    for (let i = 0; i < 30; i += 1) statuses.push((await send(...requests[i % 5])).status);
    expect(statuses).not.toContain(429);
    for (const [method, path] of requests) expect((await send(method, path)).status).toBe(429);
    expect((await send('get', '/connections')).status).toBe(200); // asks no broker
  });
});
