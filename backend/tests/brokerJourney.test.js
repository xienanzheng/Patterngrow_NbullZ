import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { fakeBrokers, KEYS } from '../dev/fakeBrokers.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { brokerTables, namesOneUser } from './brokerTables.js';

// Whole journeys through the real app and the real adapters. Only the brokers and the database are stand-ins.

const practice = await fakeBrokers();
vi.stubEnv('VERCEL', undefined);
vi.stubEnv('BROKER_TEST_SERVER', practice.address);
await import('../brokers/index.js'); // the adapters take their addresses when they are loaded
vi.unstubAllEnvs(); // without VERCEL, index.js would start a server of its own
const { default: app } = await import('../index.js');
const { fetch: realFetch } = globalThis;

const NOT_KNOWN = "The broker did not confirm this order. It may have been placed, so check the broker's own app.";
const FIND_IT = 'Find it at Interactive Brokers under Orders & Trades, AI Instructions.';

let users = 0;
let userId; // somebody else in each test, because requests are limited per user
let db;

const send = (method, path, body) => request(app)[method](`/api/broker${path}`).set('Host', 'site.test').set('Authorization', 'Bearer test-token').send(body);
const get = async (path) => (await send('get', path)).body;

const withKeys = (broker, credentials) => async () => {
  const res = await send('put', `/connections/${broker}`, { credentials, agreed: true });
  expect([res.status, res.body.error]).toEqual([200, undefined]);
};
/** As the reader's browser does it: to the broker's page, and back to this site. */
const withSignIn = (broker) => async () => {
  const { body, headers } = await send('post', `/connections/${broker}/start`);
  const page = await fetch(body.url, { redirect: 'manual' });
  const { origin, pathname, search } = new URL(page.headers.get('location'));
  expect(origin).toBe('http://site.test');
  const back = await request(app).get(`${pathname}${search}`).set('Host', 'site.test').set('Cookie', headers['set-cookie'][0].split(';')[0]);
  expect(back.headers.location).toBe(`/dashboard?tab=trading&broker=${broker}&signin=ok`);
};

const SENT = { status: 'sent', message: null };
const DRAFTED = { status: 'drafted', message: FIND_IT };
const LOST = { status: 'unknown', message: NOT_KNOWN };
// `spelled` is BRK-B as that broker writes it, and `lost` how an order ends whose answer never came.
const BROKERS = [
  { name: 'Alpaca, practice money', broker: 'alpaca', connect: withKeys('alpaca', KEYS.alpacaPaper), isPaper: true, spelled: 'BRK.B', ends: SENT, lost: LOST },
  { name: 'Alpaca, real money', broker: 'alpaca', connect: withKeys('alpaca', KEYS.alpacaLive), isPaper: false, spelled: 'BRK.B', ends: SENT, lost: LOST },
  { name: 'SnapTrade', broker: 'snaptrade', connect: withKeys('snaptrade', KEYS.snaptrade), isPaper: false, spelled: 'BRK.B', ends: SENT, lost: LOST },
  { name: 'moomoo', broker: 'moomoo', connect: withSignIn('moomoo'), isPaper: false, spelled: 'US.BRK.B', ends: SENT, lost: LOST },
  { name: 'Interactive Brokers', broker: 'ibkr', connect: withSignIn('ibkr'), isPaper: false, spelled: 'BRK B', ends: DRAFTED, lost: DRAFTED },
];
const byName = Object.fromEntries(BROKERS.map((one) => [one.name, one]));

const onlyAccount = async () => {
  const { accounts, problems } = await get('/accounts');
  expect(problems).toEqual([]);
  expect(accounts).toHaveLength(1);
  return accounts[0];
};
const preview = async (broker, order) => {
  const { id: accountId } = await onlyAccount();
  return send('post', '/orders/preview', { broker, accountId, side: 'buy', quantity: '2', type: 'limit', limitPrice: '99.5', ...order });
};
const reviewed = async (broker, symbol) => {
  const res = await preview(broker, { symbol });
  expect([res.status, res.body.error]).toEqual([201, undefined]);
  expect(practice.orders).toEqual([]);
  return res.body.order;
};
const confirm = async (id) => (await send('post', `/orders/${id}/confirm`)).body.order;
const answer = async ({ id, questionId }) => (await send('post', `/orders/${id}/answer`, { questionId })).body.order;
const decline = async ({ id, questionId }) => (await send('post', `/orders/${id}/decline`, { questionId })).body.order;
/** The same press in two tabs. Neither request goes on before the other has arrived, so both find the order as it was. */
const twice = async (press) => {
  const signedIn = await supabaseAdmin.auth.getUser();
  const both = Promise.withResolvers();
  let arrived = 0;
  supabaseAdmin.auth.getUser.mockImplementation(async () => {
    arrived += 1;
    if (arrived === 2) both.resolve();
    await both.promise;
    return signedIn;
  });
  return (await Promise.all([press(), press()])).map(({ status }) => status).toSorted();
};

beforeEach(() => {
  users += 1;
  userId = `journey-user-${users}`;
  for (const list of [practice.orders, practice.placings]) list.length = 0;
  vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  vi.stubEnv('BROKER_OWNER_IDS', userId);
  for (const name of ['LIVE_ORDERS', 'IBKR_DRAFTS']) vi.stubEnv(name, 'on');
  for (const name of ['ORDER_MAX_USD', 'ORDER_DAILY_MAX_USD', 'IBKR_DRAFT_SCOPES']) vi.stubEnv(name, '');
  db = brokerTables();
  vi.spyOn(supabaseAdmin, 'from').mockImplementation(db.from);
  vi.spyOn(supabaseAdmin.auth, 'getUser').mockImplementation(async () => ({ data: { user: { id: userId } }, error: null }));
  for (const method of ['log', 'warn', 'error']) vi.spyOn(console, method).mockImplementation(() => {});
  // A base address that does not follow the setting would reach a real broker. It fails here instead.
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    expect(String(url)).toMatch(`${practice.address}/`);
    return realFetch(url, init);
  });
});
afterEach(() => {
  expect(db.calls.filter((call) => !namesOneUser(call))).toEqual([]);
  expect(JSON.stringify([console.warn.mock.calls, console.error.mock.calls])).not.toMatch(/practice-/);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
afterAll(() => practice.close());

describe.each(BROKERS)('$name', ({ broker, connect, isPaper, spelled, ends, lost }) => {
  it('connects, shows the account, orders once, cancels and disconnects', async () => {
    await connect();
    expect((await get('/connections')).connections).toEqual([expect.objectContaining({ broker, isPaper, needsSignIn: false })]);
    const account = await onlyAccount();
    expect(account).toMatchObject({ broker, isPaper, currency: 'USD', totalValue: 6000, cash: 5000, canTrade: true, reason: null, note: null });
    const inside = `/accounts/${broker}/${account.id}`;
    const { positions, orders, problems } = await get(inside);
    expect(problems).toEqual([]);
    expect(positions).toEqual([expect.objectContaining({ symbol: 'AAPL', quantity: 10, averageCost: 80, price: 100, value: 1000, gain: 200, gainPercent: 25, currency: 'USD' })]);
    expect(orders).toEqual([]);

    const order = await reviewed(broker, 'BRK-B');
    expect(order).toMatchObject({
      status: 'previewed', isPaper, instrument: { symbol: 'BRK-B', name: expect.stringContaining('Practice stock'), currency: 'USD' }, price: 100, value: 199,
    });
    expect(await twice(() => confirm(order.id))).toEqual([ends.status, 'sending'].toSorted());
    expect(await confirm(order.id)).toMatchObject(ends);
    expect(practice.orders).toEqual([expect.objectContaining({ symbol: spelled, side: 'buy', quantity: 2, type: 'limit', limitPrice: 99.5 })]);

    const [listed] = (await get(inside)).orders;
    const waits = ends === DRAFTED ? 'waiting for you' : 'open';
    expect(listed).toMatchObject({ id: practice.orders[0].id, symbol: 'BRK-B', side: 'buy', quantity: 2, type: 'limit', limitPrice: 99.5, status: waits, canCancel: true });
    expect((await send('post', `${inside}/orders/${listed.id}/cancel`)).status).toBe(204);
    // A draft that was deleted is not listed any more.
    expect((await get(inside)).orders.map(({ status }) => status)).toEqual(ends === DRAFTED ? [] : ['cancelled']);

    expect((await send('delete', `/connections/${broker}`)).status).toBe(204);
    expect((await get('/connections')).connections).toEqual([]);
    expect(await get('/accounts')).toEqual({ accounts: [], problems: [] });
    expect(practice.orders).toHaveLength(1);
  });

  it('refuses a stock listed abroad before it asks the broker', async () => {
    await connect();
    const { id: accountId } = await onlyAccount();
    fetch.mockClear();
    const res = await send('post', '/orders/preview', { broker, accountId, symbol: 'RY.TO', side: 'buy', quantity: '2', type: 'limit', limitPrice: '99.5' });
    expect([res.status, res.body.error]).toEqual([400, 'Enter a US stock or fund, such as AAPL or BRK-B.']);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends an order once when the connection is lost after the broker took it', async () => {
    await connect();
    const { id } = await reviewed(broker, 'LOST');
    expect(await confirm(id)).toMatchObject(lost);
    expect(await confirm(id)).toMatchObject(lost);
    expect(practice.orders).toHaveLength(1);
  });

  it('sends an order once when the broker answers too slowly', async () => {
    await connect();
    const { id } = await reviewed(broker, 'SLOW');
    const waits = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const wait = new AbortController();
      waits.push(wait);
      return wait.signal;
    });
    const confirming = confirm(id);
    await vi.waitFor(() => expect(practice.orders).toHaveLength(1));
    expect(await confirm(id)).toMatchObject({ status: 'sending' });
    waits.forEach((wait) => wait.abort(new DOMException('The wait is over', 'TimeoutError')));
    expect(await confirming).toMatchObject(lost);
    expect(await confirm(id)).toMatchObject(lost);
    expect(practice.orders).toHaveLength(1);
  });

  // At Interactive Brokers a no is only believed after a second look at the drafts, three seconds later.
  it('says why the broker refused an order', { timeout: 15_000 }, async () => {
    await connect();
    const { id } = await reviewed(broker, 'NOPE');
    const look = ends === DRAFTED ? ' Look at Interactive Brokers under Orders & Trades, AI Instructions, before you review the order again.' : '';
    const refused = { status: 'refused', message: `This practice broker refuses every order for this stock.${look}` };
    expect(await confirm(id)).toMatchObject(refused);
    expect(await confirm(id)).toMatchObject(refused);
    expect(practice.orders).toEqual([]);
    expect(practice.placings).toHaveLength(1);
  });
});

// A draft at Interactive Brokers is not an order yet, so it takes no shares.
it.each([
  ['Alpaca, real money', 'This order sells more AAPL than this account holds after the sales that are still open. This site sells no borrowed shares.'],
  ['SnapTrade', 'This order sells more AAPL than this account holds after the sales that are still open or not counted yet. This site sells no borrowed shares.'],
  ['moomoo', 'You can sell at most 2 shares of AAPL from this account. This site sells no borrowed shares.'],
])('%s has fewer shares to sell while a sale is waiting', async (name, problem) => {
  const { broker, connect } = byName[name];
  await connect();
  const sell = (quantity) => preview(broker, { symbol: 'AAPL', side: 'sell', quantity, limitPrice: '101' });
  const { body: { order: first } } = await sell('8');
  expect(await confirm(first.id)).toMatchObject(SENT);
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 60_000 }); // or the second one comes too soon after the first
  const { body: { order: second, error } } = await sell('3');
  expect(second ? (await confirm(second.id)).message : error).toBe(problem); // SnapTrade is asked for this only at the end
  expect(practice.orders).toEqual([expect.objectContaining({ side: 'sell', quantity: 8 })]);
});

describe('a broker that asks first', () => {
  const isYes = (url) => String(url).endsWith('/order_confirm');

  it('moomoo gets the order after one yes, and only once', async () => {
    await byName.moomoo.connect();
    const { id } = await reviewed('moomoo', 'ASKS');
    const question = await confirm(id);
    expect(question).toMatchObject({ status: 'question', message: 'This is a practice question. Do you want to continue?', questionId: expect.any(String) });
    expect(await confirm(id)).toMatchObject({ status: 'question' });
    expect(practice.orders).toEqual([]);
    expect(practice.placings).toHaveLength(1);

    expect(await twice(() => answer(question))).toEqual(['sending', 'sent']);
    expect(await answer(question)).toMatchObject(SENT);
    expect(practice.orders).toEqual([expect.objectContaining({ symbol: 'US.ASKS', quantity: 2 })]);
    expect(practice.placings).toHaveLength(2); // the order, and one yes

    // One order proves one yes only because the practice server counts each yes: the same one again is a second order.
    await realFetch(...fetch.mock.calls.find(([url]) => isYes(url)));
    expect(practice.orders).toHaveLength(2);
  });

  it('moomoo gets nothing after a no, also when a yes follows from another tab', async () => {
    await byName.moomoo.connect();
    const { id } = await reviewed('moomoo', 'ASKS');
    const question = await confirm(id);
    fetch.mockClear();
    const declined = { id, status: 'refused', message: 'You chose not to send it, so nothing was ordered.', questionId: null };
    expect(await decline(question)).toMatchObject(declined);
    expect(await answer(question)).toMatchObject(declined);
    expect(await confirm(id)).toMatchObject(declined);
    expect(fetch).not.toHaveBeenCalled(); // no broker was asked
    expect(practice.orders).toEqual([]);
    expect(practice.placings).toHaveLength(1); // the order that led to the question
    expect((await get('/orders')).orders).toEqual([expect.objectContaining(declined)]);
  });

  it('moomoo gets the order once when the connection is lost after the yes', async () => {
    await byName.moomoo.connect();
    const { id } = await reviewed('moomoo', 'ASKS');
    const question = await confirm(id);
    const ask = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, init) => {
      const response = await ask(url, init);
      if (isYes(url)) throw new TypeError('fetch failed');
      return response;
    });
    expect(await answer(question)).toMatchObject(LOST);
    expect(await answer(question)).toMatchObject(LOST);
    expect(practice.orders).toHaveLength(1);
    expect(practice.placings).toHaveLength(2);
  });

  it('SnapTrade has an order that waits for a yes in the app of the broker', async () => {
    await byName.SnapTrade.connect();
    const { id } = await reviewed('snaptrade', 'ASKS');
    expect(await confirm(id)).toMatchObject({ status: 'waiting' });
    expect(practice.orders).toHaveLength(1);
    expect(practice.placings).toHaveLength(1);
    const { id: accountId } = await onlyAccount();
    expect((await get(`/accounts/snaptrade/${accountId}`)).orders).toEqual([expect.objectContaining({ symbol: 'ASKS', status: 'waiting for you' })]);
  });
});

it.each(['moomoo', 'Interactive Brokers'])('%s renews a sign-in whose time is over', async (name) => {
  await byName[name].connect();
  fetch.mockClear();
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3 * 3_600_000 });
  await onlyAccount();
  expect(fetch.mock.calls.filter(([url]) => /\/token$/.test(url))).toHaveLength(1);
});

it('Interactive Brokers is told when its connection ends', async () => {
  await byName['Interactive Brokers'].connect();
  fetch.mockClear();
  await send('delete', '/connections/ibkr');
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${practice.address}/api.ibkr.com/oauth2/api/v1/token/revoke`]);
});

it('SnapTrade says that the practice brokers have no page for adding a brokerage', async () => {
  await byName.SnapTrade.connect();
  const res = await send('post', '/connections/snaptrade/portal');
  expect([res.status, res.body.error]).toEqual([422, 'The practice brokers have no page for this. One brokerage is connected already.']);
});

describe('BROKER_TEST_SERVER', () => {
  /** The addresses of all brokers, as they are when the site starts with these settings. */
  const addresses = async (server, vercel) => {
    vi.stubEnv('BROKER_TEST_SERVER', server);
    vi.stubEnv('VERCEL', vercel);
    vi.resetModules();
    const [alpaca, snaptrade, moomoo, ibkr] = (await import('../brokers/index.js')).adapters;
    const asked = [];
    fetch.mockImplementation(async (url) => {
      asked.push(String(url).split('?')[0]);
      return new Response('{}', { status: 401 });
    });
    const credentials = { accessToken: 'practice', clientId: 'practice', consumerKey: 'practice', scope: '' };
    const attempts = [
      () => alpaca.verify(credentials), // at the address for practice money, then at the one for real money
      () => alpaca.latestPrice({ credentials, isPaper: false }, 'a-1', { instrument: { symbol: 'AAPL' } }),
      () => snaptrade.verify(credentials),
      () => moomoo.listAccounts({ credentials }),
      () => ibkr.listPositions({ credentials }),
    ];
    for (const attempt of attempts) await expect(attempt()).rejects.toMatchObject({ code: expect.any(String) });
    return [...asked, ...[moomoo, ibkr].flatMap(({ oauth }) => [oauth.registerUrl, oauth.authorizeUrl, oauth.tokenUrl]), ibkr.oauth.revokeUrl, ibkr.oauth.extra.resource];
  };
  const REAL = [
    'https://paper-api.alpaca.markets/v2/account',
    'https://api.alpaca.markets/v2/account',
    'https://data.alpaca.markets/v2/stocks/AAPL/trades/latest',
    'https://api.snaptrade.com/snapTrade/partners',
    'https://webapi.moomoo.com/api/v1.0/accounts/authorized_trd_accs',
    'https://api.ibkr.com/v1/api/mcp-public',
    'https://webapi.moomoo.com/oauth2/register',
    'https://webapi.moomoo.com/oauth2/authorize/confirm',
    'https://webapi.moomoo.com/oauth2/token',
    'https://api.ibkr.com/oauth2/register',
    'https://api.ibkr.com/oauth2/authorize',
    'https://api.ibkr.com/oauth2/api/v1/token',
    'https://api.ibkr.com/oauth2/api/v1/token/revoke',
    'https://api.ibkr.com/v1/api/mcp-public',
  ];

  // Without the value, which may hold anything.
  const NOT_USED = 'BROKER_TEST_SERVER is filled in but not used, so this server asks the real brokers. It has to begin with http://localhost or http://127.0.0.1, and Vercel never uses it.';
  const warnings = () => console.warn.mock.calls.filter(([text]) => text.includes('BROKER_TEST_SERVER'));

  it.each(['http://localhost:4010', 'http://127.0.0.1:4010', 'http://localhost:4010/'])('takes the place of every broker: %s', async (server) => {
    const { origin } = new URL(server);
    expect(await addresses(server, undefined)).toEqual(REAL.map((address) => address.replace('https://', `${origin}/`)));
    expect(warnings()).toEqual([]);
  });

  it.each([
    undefined, '', 'on', 'localhost:4010', 'https://localhost:4010', 'ftp://localhost:4010', 'http://example.com', 'http://192.168.1.5:4010', 'http://0.0.0.0:4010',
    'http://localhost.example.com', 'http://127.0.0.1.example.com', 'http://localhost@example.com', 'http://example.com/http://localhost:4010',
  ])('is ignored when it is %s, and the log says so when it is filled in', async (server) => {
    expect(await addresses(server, undefined)).toEqual(REAL);
    expect(warnings()).toEqual(server ? [[NOT_USED]] : []);
  });

  it.each(['1', 'true', '0'])('is ignored when VERCEL is %s, and the log says so', async (vercel) => {
    expect(await addresses('http://localhost:4010', vercel)).toEqual(REAL);
    expect(warnings()).toEqual([[NOT_USED]]);
  });
});
