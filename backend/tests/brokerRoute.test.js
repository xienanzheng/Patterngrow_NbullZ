import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { openConnection, saveConnection } from '../brokers/connections.js';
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
  terms: null,
};
const SNAPTRADE = {
  id: 'snaptrade', name: 'SnapTrade', kind: 'keys',
  fields: [{ name: 'clientId', label: 'Client ID', secret: false }, { name: 'consumerKey', label: 'Consumer key', secret: true }],
  terms: { text: expect.stringContaining('End User Terms'), url: 'https://snaptrade.com/terms-and-conditions' },
};
const MOOMOO = {
  id: 'moomoo', name: 'moomoo', kind: 'oauth', terms: null, beforeSignIn: expect.stringContaining('start unticked'),
  afterDisconnect: { text: expect.stringContaining('developer console'), url: 'https://open.moomoo.com/dashboard' },
};
const INTERACTIVE_BROKERS = {
  id: 'ibkr', name: 'Interactive Brokers', kind: 'oauth', terms: null, beforeSignIn: expect.stringContaining('Choose Review & Approve on their page.'),
  signInProblems: { mode: expect.stringContaining('Connect again and choose Review & Approve.') },
};
const SNAPTRADE_KEYS = { clientId: 'test-key-client', consumerKey: 'test-secret-consumer' };
const ACCOUNT = { id: 'acc-1', account_number: 'PA3TEST1234', status: 'ACTIVE', currency: 'USD', equity: '10250.50', cash: '250.5', buying_power: '500' };
const PAPER_ACCOUNT = {
  broker: 'alpaca', id: 'acc-1', name: 'Practice account', institution: 'Alpaca', lastDigits: '1234', currency: 'USD',
  totalValue: 10250.5, cash: 250.5, buyingPower: 500, isPaper: true, canTrade: true, reason: null, note: null,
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
const connectSnaptrade = () => saveConnection(userId, 'snaptrade', { credentials: SNAPTRADE_KEYS, isPaper: false, label: 'SnapTrade' });
const connectAlpaca = () => connect('alpaca', true);
const connectBoth = async () => {
  vi.stubEnv('BROKER_OWNER_IDS', userId);
  await connectAlpaca();
  await connect('fake', false);
};
/** No answer may hold a credential or what only the server needs. */
const isClean = (text) => expect(text).not.toMatch(/test-key|test-secret|test-ref|test-link|sealed|"ref"|"credentials"|v1\./);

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
    '/v2/positions': json([{ symbol: 'AAPL', asset_class: 'us_equity', qty: '3', avg_entry_price: '190', current_price: '200', market_value: '600', unrealized_pl: '30', unrealized_plpc: '0.05' }]),
    '/v2/orders': json([]),
    '/v2/assets/AAPL': json({ symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', tradable: true }),
    '/v2/stocks/AAPL/trades/latest': () => json({ trade: { p: 191, t: new Date().toISOString() } })(),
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
    listPositions: vi.fn(async () => ({ rows: [{ ...POSITION, symbol: 'BRK-B' }], omitted: 3 })),
    listOrders: vi.fn(async () => []),
    cancel: vi.fn(async () => {}),
  };
  adapters.push(fake);
});
afterEach(() => {
  adapters.pop();
  expect(db.calls.filter((call) => !namesOneUser(call))).toEqual([]);
  isClean(JSON.stringify([console.warn.mock.calls, console.error.mock.calls]));
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('every route', () => {
  it.each([
    ['get', '/connections'], ['put', '/connections/alpaca'], ['delete', '/connections/alpaca'], ['get', '/accounts'], ['get', '/accounts/alpaca/acc-1'],
    ['get', '/holdings'], ['post', '/orders/preview'], ['post', '/orders/o-1/confirm'], ['get', '/orders/o-1'], ['get', '/orders'],
    ['post', '/accounts/alpaca/acc-1/orders/o-1/cancel'], ['post', '/connections/snaptrade/portal'], ['post', '/connections/moomoo/start'],
    ['post', '/orders/o-1/answer'], ['post', '/orders/o-1/decline'],
  ])('%s %s needs a sign-in', async (method, path) => {
    const res = await request(app)[method](`/api/broker${path}`).send(method === 'get' ? undefined : {});
    expect(res.status).toBe(401);
    expect(supabaseAdmin.from).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['put', '/connections/other', { credentials: {} }], ['delete', '/connections/other'], ['get', '/accounts/other/acc-1'],
    ['post', '/orders/preview', { ...ORDER, broker: 'other' }], ['post', '/accounts/other/acc-1/orders/o-1/cancel'], ['post', '/connections/other/portal'],
    ['post', '/connections/other/start'],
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
      ready: true, realAccounts: false, liveOrders: false, userId, limits: null,
      connections: [], brokers: [{ ...ALPACA, paperOnly: true }],
    });
  });

  it('tells a user who is not listed nothing about real orders', async () => {
    vi.stubEnv('LIVE_ORDERS', 'on');
    vi.stubEnv('ORDER_MAX_USD', '50000');
    vi.stubEnv('BROKER_OWNER_IDS', 'somebody-else');
    expect((await send('get', '/connections')).body).toMatchObject({ ready: true, realAccounts: false, liveOrders: false, limits: null });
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
        { broker: 'alpaca', isPaper: true, label: null, connectedAt: expect.any(String), needsSignIn: false, signInEnds: null },
        { broker: 'fake', isPaper: false, label: null, connectedAt: expect.any(String), needsSignIn: false, signInEnds: null },
      ],
      brokers: [{ ...ALPACA, paperOnly: false }, { ...SNAPTRADE, paperOnly: false }, { ...MOOMOO, paperOnly: false }, { ...INTERACTIVE_BROKERS, paperOnly: false }, { id: 'fake', name: 'Fake', kind: 'keys', fields: fake.fields, paperOnly: false }],
    });
    isClean(res.text);
  });

  describe('is not ready without an encryption key, and before the SQL has been run', () => {
    const noTables = () => { db.fail = ({ table }) => (table === 'broker_orders' ? { code: 'PGRST205', message: 'no table' } : null); };

    it('and says so to everybody', async () => {
      vi.stubEnv('BROKER_ENCRYPTION_KEY', '');
      expect((await send('get', '/connections')).body).toMatchObject({ ready: false, limits: null });
      vi.stubEnv('BROKER_OWNER_IDS', userId);
      expect((await send('get', '/connections')).body).toMatchObject({ ready: false, limits: { spent: 0 } });
      vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
      noTables();
      const res = await send('get', '/connections');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ready: false, limits: { spent: null } });
    });

    const [TABLES, KEY] = ['the tables of backend/sql/broker_accounts.sql', 'a BROKER_ENCRYPTION_KEY that this server can read'];
    it.each([
      ['the tables', noTables, TABLES], ['the key', () => vi.stubEnv('BROKER_ENCRYPTION_KEY', ''), KEY],
      ['a key of 32 bytes', () => vi.stubEnv('BROKER_ENCRYPTION_KEY', 'test-secret-that-is-too-short'), KEY],
      ['both', () => { noTables(); vi.stubEnv('BROKER_ENCRYPTION_KEY', ''); }, `${TABLES} and ${KEY}`],
    ])('and logs once per start what is missing, for a listed user only: %s', async (_name, take, missing) => {
      vi.resetModules(); // the server starts again
      const [{ default: started }, { supabaseAdmin: client }] = await Promise.all([import('../index.js'), import('../utils/supabaseClient.js')]);
      vi.spyOn(client, 'from').mockImplementation(db.from);
      vi.spyOn(client.auth, 'getUser').mockImplementation(async () => ({ data: { user: { id: userId } }, error: null }));
      const ask = async () => (await request(started).get('/api/broker/connections').set('Authorization', 'Bearer test-token')).body.ready;

      vi.stubEnv('BROKER_OWNER_IDS', userId);
      expect(await ask()).toBe(true);
      take();
      vi.stubEnv('BROKER_OWNER_IDS', '');
      expect(await ask()).toBe(false);
      expect(console.warn).not.toHaveBeenCalled();
      vi.stubEnv('BROKER_OWNER_IDS', userId);
      expect([await ask(), await ask()]).toEqual([false, false]);
      expect(console.warn.mock.calls).toEqual([['No broker can be connected yet. Missing:', missing]]);
    });
  });
});

describe('PUT /connections/:broker', () => {
  const put = (credentials, broker = 'alpaca') => send('put', `/connections/${broker}`, { credentials });

  it('checks the keys at Alpaca and stores them sealed', async () => {
    const res = await put({ keyId: ` ${KEYS.keyId} `, secretKey: `${KEYS.secretKey}\n`, extra: 'x' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ connection: { broker: 'alpaca', isPaper: true, label: 'Practice account', connectedAt: expect.any(String), needsSignIn: false, signInEnds: null } });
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

  describe('for a broker with terms', () => {
    const agree = (body) => send('put', '/connections/snaptrade', { credentials: SNAPTRADE_KEYS, ...body });
    beforeEach(() => {
      vi.stubEnv('BROKER_OWNER_IDS', userId);
      answers['/snapTrade/partners'] = json({ can_access_trades: true, allowed_brokerages: [] });
    });

    it.each([[{}], [{ agreed: false }], [{ agreed: 'true' }], [{ agreed: 1 }]])('answers 400 without a yes to them (%j)', async (body) => {
      const res = await agree(body);
      expect([res.status, res.body]).toEqual([400, { error: 'To connect SnapTrade, agree to its terms first.', code: 'BAD_REQUEST' }]);
      expect(fetch).not.toHaveBeenCalled();
      expect(db.rows.broker_connections).toEqual([]);
    });

    it('keeps with the credentials when the reader agreed, and to what', async () => {
      const before = Date.now();
      const res = await agree({ agreed: true });
      expect(res.status).toBe(200);
      expect(res.body.connection).toMatchObject({ broker: 'snaptrade', isPaper: false, label: 'SnapTrade', needsSignIn: false });
      isClean(res.text);
      const { credentials } = await openConnection(userId, 'snaptrade');
      expect(credentials).toEqual({ ...SNAPTRADE_KEYS, agreement: { url: 'https://snaptrade.com/terms-and-conditions', at: expect.any(String) } });
      expect(Date.parse(credentials.agreement.at)).toBeGreaterThanOrEqual(before);
      expect(JSON.stringify(db.rows)).not.toMatch(/test-key|test-secret|terms-and-conditions/);
    });

    it('is only for a user who may use real accounts', async () => {
      vi.stubEnv('BROKER_OWNER_IDS', '');
      expect((await agree({ agreed: true })).status).toBe(422);
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  it('takes no keys for a broker where the reader signs in', async () => {
    vi.stubEnv('BROKER_OWNER_IDS', userId);
    const res = await put(KEYS, 'moomoo');
    expect([res.status, res.body]).toEqual([400, { error: 'moomoo is connected by signing in there, not with keys.', code: 'BAD_REQUEST' }]);
    expect(db.rows.broker_connections).toEqual([]);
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

describe('POST /connections/:broker/portal', () => {
  const LINK = 'https://app.snaptrade.com/snapTrade/redeemToken?token=test-link';
  const open = (body, broker = 'snaptrade') => send('post', `/connections/${broker}/portal`, body);
  const sentBodies = () => fetch.mock.calls.map(([url, { body }]) => [new URL(url).pathname, JSON.parse(body)]);
  beforeEach(async () => {
    answers['/snapTrade/login'] = json({ redirectURI: LINK, sessionId: 's-1' });
    await connectSnaptrade();
  });

  it('gives the page where a brokerage is added or repaired, which leads back to the Trading page', async () => {
    vi.stubEnv('BROKER_OWNER_IDS', userId);
    const res = await open({}).set('Origin', 'http://localhost:5173');
    expect([res.status, res.body]).toEqual([200, { url: LINK }]);
    await open({ reconnect: 'connection-1' }).set('Origin', 'http://localhost:5173');
    const body = { connectionType: 'trade-if-available', customRedirect: 'http://localhost:5173/dashboard?tab=trading' };
    expect(sentBodies()).toEqual([['/snapTrade/login', body], ['/snapTrade/login', { ...body, reconnect: 'connection-1' }]]);
  });

  it('leads back to its own address when the browser names no other', async () => {
    vi.stubEnv('BROKER_OWNER_IDS', userId);
    await open().set('Host', 'site.test').set('X-Forwarded-Proto', 'https');
    expect(sentBodies()[0][1].customRedirect).toBe('https://site.test/dashboard?tab=trading');
  });

  it('stores and logs nothing of the link', async () => {
    vi.stubEnv('BROKER_OWNER_IDS', userId);
    const before = JSON.stringify(db.rows);
    await open({});
    expect(JSON.stringify(db.rows)).toBe(before);
    for (const method of ['log', 'info']) vi.spyOn(console, method).mockImplementation(() => {});
    answers['/snapTrade/login'] = json({ redirectURI: LINK.replace('https', 'http') });
    const res = await open({});
    expect([res.status, res.body]).toEqual([502, { error: 'SnapTrade did not give a page to open. Please try again.', code: 'UNREACHABLE' }]);
    expect(JSON.stringify([console.log.mock.calls, console.info.mock.calls])).toBe('[[],[]]'); // the end of every test looks at the others
  });

  it('is only for a user who may use real accounts', async () => {
    const refused = [422, { error: 'Your sign-in can only use practice accounts on this site.', code: 'REFUSED' }];
    const connected = await open({});
    expect([connected.status, connected.body]).toEqual(refused);
    await send('delete', '/connections/snaptrade');
    const res = await open({});
    expect([res.status, res.body]).toEqual(refused);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('answers 404 where there is no such page, and without a connection', async () => {
    vi.stubEnv('BROKER_OWNER_IDS', userId);
    await connectAlpaca();
    const none = await open({}, 'alpaca');
    expect([none.status, none.body]).toEqual([404, { error: 'Alpaca has no page for adding a brokerage.', code: 'NOT_FOUND' }]);
    await send('delete', '/connections/snaptrade');
    const res = await open({});
    expect([res.status, res.body]).toEqual([404, { error: 'SnapTrade is not connected.', code: 'NOT_FOUND' }]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([[5], [{ id: 'x' }], ['']])('answers 400 to a brokerage of %j', async (reconnect) => {
    vi.stubEnv('BROKER_OWNER_IDS', userId);
    const res = await open({ reconnect });
    expect([res.status, res.body]).toEqual([400, { error: 'The request could not be read.', code: 'BAD_REQUEST' }]);
    expect(fetch).not.toHaveBeenCalled();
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
    expect(res.body).toEqual({ accounts: [PAPER_ACCOUNT], problems: [{ broker: 'fake', isPaper: false, code, message }] });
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
      accounts: [PAPER_ACCOUNT], problems: [{ broker: 'fake', isPaper: false, code: 'REFUSED', message: 'Your sign-in can only use practice accounts on this site.' }],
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
    expect(res.body).toEqual({ positions: [POSITION], omitted: 0, orders: [], problems: [] });
  });

  it('says how many holdings are not in the list', async () => {
    await connectBoth();
    expect((await send('get', '/accounts/fake/fake-1')).body).toMatchObject({ positions: [{ symbol: 'BRK-B' }], omitted: 3 });
  });

  it('has null for a list the broker did not deliver, which is not an empty one', async () => {
    await connectAlpaca();
    answers['/v2/orders'] = json({}, 500);
    const problem = { broker: 'alpaca', isPaper: true, code: 'UNREACHABLE', message: 'The broker could not be reached. Please try again.' };
    expect((await send('get', '/accounts/alpaca/acc-1')).body).toEqual({ positions: [POSITION], omitted: 0, orders: null, problems: [problem] });
    answers['/v2/positions'] = json({}, 500);
    expect((await send('get', '/accounts/alpaca/acc-1')).body).toEqual({ positions: null, omitted: null, orders: null, problems: [problem] });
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
      omitted: 3, problems: [], asOf: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
    });
  });

  it('keeps what could be read', async () => {
    await connectBoth();
    fake.listPositions.mockRejectedValue(new BrokerError('RATE_LIMITED'));
    const res = await send('get', '/holdings');
    expect(res.status).toBe(200);
    expect(res.body.accounts).toHaveLength(2);
    expect(res.body.positions.map((position) => position.broker)).toEqual(['alpaca']);
    expect(res.body.omitted).toBe(0);
    expect(res.body.problems).toEqual([{ broker: 'fake', isPaper: false, code: 'RATE_LIMITED', message: 'The broker is getting too many requests. Please try again shortly.' }]);
  });

  it('says of each problem whether it is about practice money, and says the same thing once for each kind', async () => {
    await connectBoth();
    const message = 'The broker could not be reached. Please try again.';
    fake.listAccounts.mockResolvedValue([true, false, false, undefined, null].map((isPaper, i) => ({ ...FAKE_ACCOUNT, id: `fake-${i}`, isPaper })));
    fake.listPositions.mockRejectedValue(new BrokerError('UNREACHABLE'));
    expect((await send('get', '/holdings')).body.problems).toEqual([true, false, null].map((isPaper) => ({ broker: 'fake', isPaper, code: 'UNREACHABLE', message })));

    for (const path of ['/v2/account', '/v2/positions']) answers[path] = json({}, 500);
    fake.listAccounts.mockRejectedValue(new BrokerError('UNREACHABLE'));
    const { problems } = (await send('get', '/holdings')).body; // the faster broker is first
    expect(Object.fromEntries(problems.map(({ broker, isPaper }) => [broker, isPaper]))).toEqual({ alpaca: true, fake: false });
    expect(problems).toHaveLength(2);
  });
});

describe('orders', () => {
  const whileOpen = () => vi.useFakeTimers({ now: Date.parse('2026-12-28T15:00:00Z'), toFake: ['Date'] });

  it('go from a preview to a confirm, and are listed', async () => {
    whileOpen();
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

  it('go to a brokerage behind SnapTrade, and say when its answer names another order', async () => {
    whileOpen();
    vi.stubEnv('BROKER_OWNER_IDS', userId);
    vi.stubEnv('LIVE_ORDERS', 'on');
    await connectSnaptrade();
    const stock = { id: 'stock-1', symbol: 'BRK.B', raw_symbol: 'BRK.B', description: 'Berkshire Hathaway Inc. Class B', currency: { id: 'usd', code: 'USD' }, exchange: { name: 'NYSE' }, type: { code: 'cs' } };
    Object.assign(answers, {
      '/snapTrade/partners': json({ can_access_trades: true, allowed_brokerages: [{ slug: 'WEBULL' }] }),
      '/authorizations': json([{ id: 'c-1', type: 'trade', disabled: false, brokerage: { slug: 'WEBULL', display_name: 'Webull', allows_trading: true } }]),
      '/accounts/all': json({ results: [{ kind: 'investment', id: 'a-1', connection_id: 'c-1', status: 'open', display_name: 'Individual' }] }),
      '/accounts/a-1/balances/v2': json({ net_value: { amount: '900', currency: 'USD' }, cash: [{ currency: 'USD', amount: '400' }] }),
      '/accounts/a-1/orders/recent': json({ results: [] }),
      '/accounts/a-1/symbols': json([stock]),
      '/accounts/a-1/quotes': json([{ symbol: stock, last_trade_price: 410 }]),
      '/trade/impact': json({}, 503),
      '/trade/place': json({ brokerage_order_id: 'b-1', status: 'PENDING', universal_symbol: stock, action: 'BUY', total_quantity: '10', limit_price: '400' }),
    });
    const typed = { broker: 'snaptrade', accountId: 'a-1', symbol: 'brk-b', side: 'buy', quantity: '1', type: 'limit', limitPrice: '400' };
    const previewed = await send('post', '/orders/preview', typed);
    expect(previewed.body.order).toMatchObject({
      accountName: 'Individual', isPaper: false, symbol: 'BRK-B', price: 410, value: 400, fees: null,
      warnings: ['This price may be delayed.', "SnapTrade could not check this order with your broker. The value is this site's own estimate."],
    });
    const confirmed = await send('post', `/orders/${previewed.body.order.id}/confirm`);
    const outcome = { status: 'sent', brokerOrderId: 'b-1', message: "Your broker's answer does not match what you confirmed. Check this order in your broker's app now." };
    expect(confirmed.body.order).toMatchObject(outcome);
    expect((await send('get', '/orders')).body.orders).toEqual([expect.objectContaining(outcome)]);
    const sent = fetch.mock.calls.filter(([url]) => new URL(url).pathname === '/trade/place').map(([, { body }]) => JSON.parse(body));
    expect(sent).toEqual([expect.objectContaining({ universal_symbol_id: 'stock-1', units: 1, price: 400, client_order_id: previewed.body.order.id })]);
    for (const res of [previewed, confirmed]) isClean(res.text);
  });

  it('go to moomoo with a token that is renewed between the preview and the confirm, and wait for the answer to its question', async () => {
    whileOpen();
    vi.stubEnv('BROKER_OWNER_IDS', userId);
    vi.stubEnv('LIVE_ORDERS', 'on');
    const credentials = { clientId: 'client-1', accessToken: 'test-key-1', refreshToken: 'test-secret-1', scope: 'quote:read trade:read trade:write accid:1' };
    await saveConnection(userId, 'moomoo', { credentials: { ...credentials, expiresAt: Date.now() + 3 * 60_000 }, isPaper: false });
    const [quotes, accounts] = ['/api/v1.0/quote', '/api/v1.0/accounts'];
    const ok = (d) => json({ s: 'ok', d });
    const found = (list) => json({ ret_code: 0, data: list });
    const stock = { code: 'US.BRK.B', market: 'US', name: 'Berkshire Hathaway-B', exchange: 'NYSE' };
    Object.assign(answers, {
      '/oauth2/token': json({ access_token: 'test-key-2', token_type: 'Bearer', expires_in: 7200 }),
      [`${accounts}/authorized_trd_accs`]: ok({ accounts: [{ account_id_str: '281756479194114175', security_firm: 'FUTUSG', enable_market: [2], display_name: 'Cash Account (1087)' }] }),
      [`${accounts}/281756479194114175/funds`]: ok({ total_assets: '900', us_cash: '400' }),
      [`${quotes}/search-quote`]: found({ items: [{ ...stock, sec_type: 'STOCK' }] }),
      [`${quotes}/stock-basicinfo`]: found({ basic_list: [{ ...stock, state: 'NORMAL', stock_type: 'STOCK', suspension: false }] }),
      [`${quotes}/stock-quote`]: found({ quote_list: [{ ...stock, last_price: 410, open_price: 405, data_time: Date.now() }] }),
      [`${accounts}/281756479194114175/acctradinginfo`]: ok({ max_cash_buy: '1', max_position_sell: '0' }),
      [`${accounts}/281756479194114175/orders`]: json({ s: 'error', errmsg: 'Do you want to continue?', need_order_confirm: true, confirm_id: 'test-ref-1' }),
      [`${accounts}/281756479194114175/order_confirm`]: ok({ order_id: 'FH1D5A40DCB7B63000' }),
    });
    const typed = { broker: 'moomoo', accountId: '281756479194114175', symbol: 'brk-b', side: 'buy', quantity: '1', type: 'limit', limitPrice: '400' };
    const previewed = await send('post', '/orders/preview', typed);
    const { id } = previewed.body.order;
    expect(previewed.body.order).toMatchObject({
      accountName: 'Cash Account (1087)', isPaper: false, symbol: 'BRK-B', price: 410, value: 400, fees: null,
      warnings: ['Fees are not included. moomoo gives them after the order.'],
    });

    vi.setSystemTime(Date.now() + 2.5 * 60_000);
    const confirmed = await send('post', `/orders/${id}/confirm`);
    expect(confirmed.body.order).toMatchObject({ status: 'question', message: 'Do you want to continue?', brokerOrderId: null });
    expect((await send('post', `/orders/${id}/answer`)).body).toEqual(confirmed.body); // a yes to no question in particular
    const { questionId } = confirmed.body.order;
    const answered = await send('post', `/orders/${id}/answer`, { questionId });
    expect([answered.status, answered.body.order]).toEqual([200, expect.objectContaining({ id, status: 'sent', message: null, brokerOrderId: 'FH1D5A40DCB7B63000' })]);
    expect((await send('post', `/orders/${id}/answer`, { questionId })).body).toEqual(answered.body);

    const sent = (path) => fetch.mock.calls.filter(([url, { method }]) => method === 'POST' && new URL(url).pathname.endsWith(path))
      .map(([, { headers, body }]) => [headers.Authorization, path === '/token' ? String(body) : JSON.parse(body)]);
    expect(sent('/token')).toEqual([[undefined, 'grant_type=refresh_token&refresh_token=test-secret-1&client_id=client-1']]);
    expect(sent('/orders')).toEqual([['Bearer test-key-2', expect.objectContaining({ code: 'US.BRK.B', qty: '1', price: '400.00', client_request_id: id })]]);
    expect(sent('/order_confirm')).toEqual([['Bearer test-key-2', { confirm_id: 'test-ref-1' }]]);
    // For the preview, and again before the order and before the yes.
    expect(fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/acctradinginfo'))).toHaveLength(3);
    for (const res of [previewed, confirmed, answered]) isClean(res.text);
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

  it('are not sent after a no to the question of the broker', async () => {
    await connectAlpaca();
    const { order: { id } } = (await send('post', '/orders/preview', ORDER)).body;
    const questionId = '00000000-0000-4000-8000-000000000001';
    Object.assign(db.rows.broker_orders[0], { status: 'question', message: 'Continue?', question_id: questionId, updated_at: new Date().toISOString() });
    const decline = (body) => send('post', `/orders/${id}/decline`, body);
    for (const body of [undefined, {}, { questionId: null }]) {
      const unclear = await decline(body);
      expect([unclear.status, unclear.body]).toEqual([400, { error: 'The request could not be read.', code: 'BAD_REQUEST' }]);
    }
    const reader = userId;
    userId = 'somebody-else';
    expect((await decline({ questionId })).status).toBe(404);
    userId = reader;
    const declined = await decline({ questionId });
    expect([declined.status, declined.body]).toEqual([200, { order: expect.objectContaining({ id, status: 'refused', message: 'You chose not to send it, so nothing was ordered.' }) }]);
    expect((await send('post', `/orders/${id}/answer`, { questionId })).body).toEqual(declined.body);
    isClean(declined.text);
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

  it('ask for new keys when the broker does not take the old ones to cancel one', async () => {
    await connectBoth();
    fake.cancel.mockRejectedValue(new BrokerError('SIGN_IN_AGAIN'));
    expect((await send('post', '/accounts/fake/fake-1/orders/b-1/cancel')).status).toBe(409);
    expect((await send('get', '/connections')).body.connections.map((one) => one.needsSignIn)).toEqual([false, true]);
  });

  it('cannot all be cancelled at Alpaca by an ID that is a dot', async () => {
    await connectAlpaca();
    expect((await send('post', '/accounts/alpaca/acc-1/orders/%2E/cancel')).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('limits for one user in one minute', () => {
  it('are 20 previews, confirms and answers together, a no included', async () => {
    const statuses = [];
    const paths = ['/orders/preview', '/orders/o-1/confirm', '/orders/o-1/answer', '/orders/o-1/decline'];
    for (let i = 0; i < 21; i += 1) statuses.push((await send('post', paths[i % 4], {})).status);
    expect(statuses).toEqual([...Array(20).fill(404), 429]);
    expect((await send('get', '/accounts')).status).toBe(200); // reading has a limit of its own
  });

  const CANCEL = ['post', '/accounts/other/acc-1/orders/o-1/cancel'];

  it('are 30 requests that read from a broker, check keys there or open a page, which leave the orders to be cancelled', async () => {
    const requests = [
      ['get', '/accounts'], ['get', '/holdings'], ['get', '/accounts/other/acc-1'], ['put', '/connections/alpaca'],
      ['post', '/connections/other/portal'], ['post', '/connections/other/start'],
    ];
    const statuses = [];
    for (let i = 0; i < 30; i += 1) statuses.push((await send(...requests[i % requests.length])).status);
    expect(statuses).not.toContain(429);
    for (const [method, path] of requests) expect((await send(method, path)).status).toBe(429);
    expect((await send('get', '/connections')).status).toBe(200); // asks no broker
    expect((await send(...CANCEL)).status).toBe(404);
  });

  it('are 30 orders cancelled', async () => {
    const statuses = [];
    for (let i = 0; i < 30; i += 1) statuses.push((await send(...CANCEL)).status);
    expect(new Set(statuses)).toEqual(new Set([404]));
    const res = await send(...CANCEL);
    expect([res.status, res.body]).toEqual([429, { error: 'You can cancel 30 orders a minute. Try again in a minute.' }]);
    expect((await send('get', '/accounts')).status).toBe(200);
  });
});
