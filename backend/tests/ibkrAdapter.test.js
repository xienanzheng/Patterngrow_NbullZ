import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openConnection, saveConnection } from '../brokers/connections.js';
import ibkr from '../brokers/ibkr.js';
import { openBroker } from '../brokers/index.js';
import { finishSignIn, startSignIn } from '../brokers/oauth.js';
import { confirmOrder, previewOrder } from '../brokers/orderService.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { brokerTables, namesOneUser } from './brokerTables.js';
import { asText, IBKR, ibkrServer, refusal, TOOLS } from './ibkrServer.js';

const NOW = Date.parse('2026-12-28T15:00:00Z'); // a Monday, half an hour after the market opened
const [SECOND, MINUTE, HOUR] = [1000, 60_000, 3_600_000];
const at = (offset) => new Date(NOW + offset).toISOString();
const USER = { id: 'ibkr-user' };
const SITE = 'https://site.test';
const [REGISTER, TOKEN, REVOKE] = ['register', 'api/v1/token', 'api/v1/token/revoke'].map((path) => `https://api.ibkr.com/oauth2/${path}`);
const SECRETS = /test-(code|access|refresh)/;
const DRAFTING = 'mcp.read mcp.write mcp.orders.stage';

const AWAY = 'The broker could not be reached. Please try again.';
const OFF = 'Drafting orders at Interactive Brokers is turned off on this server.';
const VIEW_ONLY = 'Interactive Brokers was connected for viewing only. Connect it again to save drafts.';
const NO_DRAFTS = 'Interactive Brokers does not take drafts from this site at the moment.';
const NOT_ALLOWED = 'Interactive Brokers did not allow drafts for this connection.';
const CHANGED = 'Interactive Brokers has changed its tools, so this site saves no drafts until its owner has checked them.';
const NOT_CHECKED = 'This site could not check whether Interactive Brokers takes drafts at the moment. Please try again.';
const OTHER_MODE = 'This connection was not in Review & Approve mode, so this site has ended it. Connect again and choose Review & Approve.';
const DELAYED = 'This price may be delayed.';
const NOTHING_SAVED = 'Interactive Brokers could not be reached, so nothing was saved. Please review the order again.';
const UNKNOWN = 'It is not known whether Interactive Brokers saved this draft. Look there under Orders & Trades, AI Instructions, before you review the order again.';
const FIND_IT = 'Find it at Interactive Brokers under Orders & Trades, AI Instructions.';
const PAGE = 'https://www.interactivebrokers.com/portal/ai-instructions/4417';

const AAPL = 265598;
const LIMIT = { symbol: 'AAPL', side: 'buy', quantity: 3, type: 'limit', limitPrice: 198.5 };
const MARKET = { ...LIMIT, type: 'market', limitPrice: null };
const SELL = { ...LIMIT, side: 'sell' };
const SENT = { contract_id_ex: '265598', side: 'BUY', quantity: 3, order_type: 'LIMIT', limit_price: 198.5, time_in_force: 'DAY' };

const position = (change) => ({
  contract_id: AAPL, contract_description: 'AAPL', position: 5, market_price: 200, market_value: 1000, currency: 'USD', average_price: 180, unrealized_pnl: 100,
  daily_pnl: 3.5, asset_class: 'STK', ...change,
});
const balance = (currency, change) => ({
  currency, cash_balance: 1000, settled_cash: 10, net_liquidation_value: 1610, stock_market_value: 1600, unrealized_pnl: 70, realized_pnl: 0, exchange_rate: 1.3, ...change,
});
const listing = (change) => ({
  symbol: 'AAPL', underlying_contract_id: AAPL, exchange: 'NASDAQ', country_code: 'US', description: 'APPLE INC', sections: [{ security_type: 'STK' }, { security_type: 'OPT' }], ...change,
});
const snapshot = (last, status = 'REALTIME') => ({
  last: { price: 200.1, ts: (NOW - SECOND) / SECOND, halted: false, is_close: false, ...last }, 'top-status': { status },
});
const draft = (change) => ({
  id: '4400', contract_id_ex: '265598@SMART', contract_id: AAPL, side: 'BUY', quantity: 3.0, order_type: 'LIMIT', limit_price: 198.5, tif: 'DAY',
  creation_time: at(-60 * MINUTE), expiration: at(7 * 24 * 60 * MINUTE), is_new: true, symbol: 'AAPL', ...change,
});

const withCode = (code, message) => expect.objectContaining(message === undefined ? { code } : { code, message });
const failure = async (promise) => {
  const error = await promise.then(() => null, (thrown) => thrown);
  expect(error).toMatchObject({ code: expect.any(String), message: expect.any(String) });
  expect(`${error.message} ${JSON.stringify(error.cause)}`).not.toMatch(SECRETS);
  return error;
};
const failsWith = async (promise, code, message) => {
  const error = await failure(promise);
  expect([error.code, error.message]).toEqual([code, message]);
};

let server;
let checked; // what a sign-in with TOOLS adds to the credentials
let ctx;
let drafts; // what is saved at IBKR
let pauses; // how long the site waited in between
let web; // what the sign-in addresses answer
const calls = (name) => server.calls.filter(([one]) => one === name).map(([, args]) => args);
const asked = () => server.calls.map(([name]) => name);
const sentTo = (address) => fetch.mock.calls.filter(([url]) => String(url) === address).map(([, { body }]) => Object.fromEntries(new URLSearchParams(body)));
const lost = () => { throw new Error('Internal failure'); };

/** Saves a draft as IBKR does, or with a change that nobody asked for. */
const saves = (change, answer = { id: '4417', url: PAGE }) => ({ time_in_force: tif, ...fields }) => {
  drafts.push(draft({ limit_price: undefined, ...fields, id: '4417', contract_id_ex: `${fields.contract_id_ex}@SMART`, tif, creation_time: at(Date.now() - NOW), ...change }));
  return typeof answer === 'function' ? answer() : answer;
};

beforeAll(async () => { server = await ibkrServer(); });
afterAll(() => server.close());
beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.stubEnv('IBKR_DRAFTS', 'on');
  vi.stubEnv('IBKR_DRAFT_SCOPES', '');
  for (const method of ['log', 'info', 'debug', 'warn', 'error']) vi.spyOn(console, method).mockImplementation(() => {});
  web = {
    [REGISTER]: { client_id: 'client-1' },
    [TOKEN]: { access_token: 'test-access-1', refresh_token: 'test-refresh-1', token_type: 'Bearer', expires_in: 299, scope: DRAFTING },
    [REVOKE]: {},
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url) === IBKR) return server.forward(init);
    expect(Object.keys(web)).toContain(String(url));
    return new Response(JSON.stringify(web[url]));
  });
  drafts = [];
  Object.assign(server, {
    tools: TOOLS, http: () => false, isJson: false,
    answers: {
      get_flow_type: () => ({ flow_type: 'REVIEW_AND_APPROVE' }),
      get_account_positions: () => ({ positions: [position()] }),
      get_account_balances: () => ({ balances: [balance('USD'), balance('SGD', { cash_balance: 5 }), balance('BASE', { cash_balance: 1305, net_liquidation_value: 2900.5 })] }),
      get_account_summary: () => ({ currency: 'SGD', net_liquidation: '2900.5', buying_power: '99999' }),
      search_contracts: () => ({ results: [listing()] }),
      get_price_snapshot: () => snapshot(),
      get_order_instructions: () => ({ instructions: drafts }),
      create_order_instruction: saves(),
      delete_order_instruction: ({ id }) => { drafts = drafts.filter((one) => one.id !== id); return {}; },
    },
  });
  const credentials = { clientId: 'client-1', accessToken: 'test-access-1', refreshToken: 'test-refresh-1', expiresAt: NOW + 60 * MINUTE, scope: DRAFTING };
  checked ??= await ibkr.oauth.check(credentials);
  Object.assign(server, { requests: [], calls: [] });
  for (const method of ['log', 'info', 'debug', 'warn', 'error']) console[method].mockClear();
  ctx = { credentials: { ...credentials, ...checked }, isPaper: false, save: vi.fn() };
  pauses = [];
  const { setTimeout: later } = globalThis;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((run, ms, ...args) => {
    if (ms > 3 * SECOND) return later(run, ms, ...args); // how long an answer is awaited, or a connection kept
    if (ms) pauses.push(ms);
    vi.setSystemTime(Date.now() + (ms ?? 0));
    return later(run, 0, ...args);
  });
});
afterEach(async () => {
  for (const method of ['log', 'info', 'debug', 'warn', 'error']) expect(JSON.stringify(console[method].mock.calls)).not.toMatch(SECRETS);
  vi.useRealTimers();
  await vi.waitFor(() => expect(server.sessions.size).toBe(0)); // one of two questions at the same moment may fail before the other ends
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('signing in', () => {
  it('names the addresses, what is asked for, and what the reader has to know before', () => {
    vi.stubEnv('IBKR_DRAFTS', '');
    expect(ibkr).toMatchObject({
      id: 'ibkr', name: 'Interactive Brokers', kind: 'oauth', terms: null,
      beforeSignIn: 'Connecting here ends the connection of any other AI app to the same Interactive Brokers account. Choose Review & Approve on their page. Interactive Brokers does not offer this in India or Japan.',
      signInProblems: { mode: OTHER_MODE },
      oauth: {
        registerUrl: REGISTER, authorizeUrl: 'https://api.ibkr.com/oauth2/authorize', tokenUrl: TOKEN, revokeUrl: REVOKE,
        registration: {
          client_name: 'PatternGrow', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: 'mcp.read',
        },
        scope: 'mcp.read', extra: { resource: IBKR }, issuer: 'https://api.ibkr.com', daysUntilSignIn: null,
      },
    });
  });

  it.each([
    ['', '', 'mcp.read'], ['off', '', 'mcp.read'], ['true', 'mcp.read mcp.write', 'mcp.read'], ['on', '', DRAFTING], ['on', 'mcp.read mcp.write', 'mcp.read mcp.write'],
    ['on', ' mcp.read  mcp.orders.submit mcp.write ', 'mcp.read mcp.write'],
  ])('with the switch "%s" and the setting "%s" asks for "%s"', (drafting, scopes, scope) => {
    vi.stubEnv('IBKR_DRAFTS', drafting);
    vi.stubEnv('IBKR_DRAFT_SCOPES', scopes);
    expect(ibkr.oauth.scope).toBe(scope);
  });

  it.each([
    ['mcp.read', 'mcp.read', true], [DRAFTING, DRAFTING, true], ['mcp.read mcp.write', DRAFTING, true], ['mcp.read', DRAFTING, true],
    ['mcp.read mcp.write', 'mcp.read', false], [`${DRAFTING} mcp.orders.submit`, DRAFTING, false], ['mcp.read openid', DRAFTING, false], ['mcp.write', DRAFTING, false],
    ['', DRAFTING, false], [undefined, DRAFTING, false], [null, DRAFTING, false], [['mcp.read'], DRAFTING, false],
  ])('keeps the grant %j after asking for "%s": %j', (stated, wanted, isKept) => {
    expect(ibkr.oauth.granted(stated, wanted)).toEqual({ ok: isKept, problem: isKept ? null : expect.stringContaining(`asked for "${wanted}"`), revoke: true });
  });

  describe('is checked before anything is stored', () => {
    const check = () => ibkr.oauth.check(ctx.credentials);

    it('in the mode, and in what the server lists, each in its own connection', async () => {
      const names = ['get_account_positions', 'get_account_balances', 'get_account_summary', 'get_flow_type', 'search_contracts', 'get_price_snapshot', 'get_order_instructions', 'create_order_instruction', 'delete_order_instruction'];
      expect(await check()).toEqual({ askedScope: DRAFTING, toolHashes: Object.fromEntries(names.map((name) => [name, expect.stringMatching(/^[\w-]{43}$/)])) });
      expect(asked()).toEqual(['get_flow_type']);
      expect(server.requests.filter(({ method }) => method === 'initialize')).toHaveLength(2);
      expect(server.requests.filter(({ method }) => method === 'tools/list')).toHaveLength(1);
    });

    it.each([[{ flow_type: 'AUTONOMOUS' }], [{ flow_type: 'review_and_approve' }], [{ flow_type: null }], [{}]])('refuses the mode %j', async (answer) => {
      server.answers.get_flow_type = () => answer;
      const error = await failure(check());
      expect([error.code, error.message, error.cause]).toEqual(['SIGN_IN_AGAIN', OTHER_MODE, { code: 'OTHER_MODE' }]);
    });

    it.each([
      ['refuses to tell the mode', () => { server.answers.get_flow_type = () => refusal('Not now.'); }, 'REFUSED', 'Not now.'],
      ['does not list the holdings', () => { server.tools = TOOLS.filter(({ name }) => name !== 'get_account_positions'); }, 'REFUSED', 'Interactive Brokers does not show holdings to this site at the moment.'],
      ['wants to know something else for the holdings', () => {
        server.tools = TOOLS.map((tool) => (tool.name === 'get_account_balances' ? { ...tool, inputSchema: { type: 'object', required: ['account_id'] } } : tool));
      }, 'REFUSED', 'Interactive Brokers does not show holdings to this site at the moment.'],
    ])('fails when IBKR %s', async (_name, change, code, message) => {
      change();
      await failsWith(check(), code, message);
    });

    it.each([
      ['is missing', (tools) => tools.slice(1)], ['wants to know more', (tools) => [{ ...tools[0], inputSchema: { type: 'object', required: ['account_id'] } }, ...tools.slice(1)]],
    ])('and the log names the tool for holdings that %s', async (_name, change) => {
      const names = ['get_account_positions', 'get_account_balances'];
      const holdings = TOOLS.filter(({ name }) => names.includes(name));
      server.tools = [...TOOLS.filter(({ name }) => !names.includes(name)), ...change(holdings)];
      expect((await failure(check())).cause).toEqual({ code: 'missing or changed tools: get_account_positions' });
      server.tools = TOOLS.filter(({ name }) => !names.includes(name));
      expect((await failure(check())).cause).toEqual({ code: 'missing or changed tools: get_account_positions, get_account_balances' });
    });

    it('and the log has the tools for orders that this site never calls', async () => {
      server.tools = [...TOOLS, { name: 'change_order_group', inputSchema: { type: 'object' } }];
      await check();
      expect(console.warn.mock.calls).toEqual([['Interactive Brokers lists tools for orders that this site never calls:', 'get_account_orders, change_order_group']]);
    });
  });

  describe('as a whole', () => {
    let db;
    const signIn = async (change = {}) => {
      const { url, cookie } = await startSignIn(USER, ibkr, SITE);
      const state = new URL(url).searchParams.get('state');
      return finishSignIn({ query: { state, code: 'test-code', iss: 'https://api.ibkr.com', ...change }, cookie, origin: SITE });
    };
    beforeEach(() => {
      vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
      vi.stubEnv('BROKER_OWNER_IDS', USER.id);
      db = brokerTables();
      vi.spyOn(supabaseAdmin, 'from').mockImplementation(db.from);
    });
    afterEach(() => expect(db.calls.filter((call) => !namesOneUser(call))).toEqual([]));

    it('stores the connection with what was granted and what the tools looked like', async () => {
      expect(await signIn()).toEqual({ broker: 'ibkr', result: 'ok' });
      expect(sentTo(TOKEN)).toEqual([expect.objectContaining({ grant_type: 'authorization_code', client_id: 'client-1', resource: IBKR })]);
      expect((await openConnection(USER.id, 'ibkr')).credentials).toEqual({
        clientId: 'client-1', accessToken: 'test-access-1', refreshToken: 'test-refresh-1', expiresAt: NOW + 299 * SECOND, scope: DRAFTING, ...checked,
      });
      expect(sentTo(REVOKE)).toEqual([]);
      expect(console.warn.mock.calls).toEqual([['Interactive Brokers lists tools for orders that this site never calls:', 'get_account_orders']]);
    });

    it('keeps a connection that may not save drafts, and says why it has none', async () => {
      web[TOKEN].scope = 'mcp.read';
      expect(await signIn()).toEqual({ broker: 'ibkr', result: 'ok' });
      expect(console.warn.mock.calls).toContainEqual(['Interactive Brokers did not grant all that this site asked for. Missing:', 'mcp.write, mcp.orders.stage']);
      const { credentials } = await openConnection(USER.id, 'ibkr');
      expect(await ibkr.listAccounts({ ...ctx, credentials })).toEqual([expect.objectContaining({ canTrade: false, reason: NOT_ALLOWED })]);
    });

    it('has in the log why a sign-in was stopped', async () => {
      server.tools = TOOLS.filter(({ name }) => name !== 'get_account_balances');
      expect(await signIn({ iss: undefined })).toEqual({ broker: 'ibkr', result: 'failed' });
      web[TOKEN].scope = 'mcp.write';
      expect(await signIn()).toEqual({ broker: 'ibkr', result: 'failed' });
      expect(console.warn.mock.calls.filter(([text]) => !text.includes('never calls'))).toEqual([
        ['Interactive Brokers did not say in its answer who it is (no iss).'],
        ['Broker error REFUSED:', 'missing or changed tools: get_account_balances'],
        ['The sign-in at Interactive Brokers was not kept:', `Interactive Brokers granted "mcp.write", and this site asked for "${DRAFTING}".`],
      ]);
      expect(db.rows.broker_connections).toEqual([]);
    });

    it.each([[''], ['on']])('gives the access back in the other mode, also for holdings only (drafts "%s")', async (drafting) => {
      vi.stubEnv('IBKR_DRAFTS', drafting);
      web[TOKEN].scope = 'mcp.read';
      server.answers.get_flow_type = () => ({ flow_type: 'AUTONOMOUS' });
      expect(await signIn()).toEqual({ broker: 'ibkr', result: 'mode' });
      expect(sentTo(REVOKE)).toEqual([{ token: 'test-refresh-1', token_type_hint: 'refresh_token', client_id: 'client-1' }]);
      expect(db.rows.broker_connections).toEqual([]);
    });

    it.each([
      ['the right to send orders', () => { web[TOKEN].scope = `${DRAFTING} mcp.orders.submit`; }],
      ['no names for what was granted', () => { delete web[TOKEN].scope; }],
    ])('gives the access back with %s, and asks IBKR nothing', async (_name, change) => {
      change();
      expect(await signIn()).toEqual({ broker: 'ibkr', result: 'failed' });
      expect(sentTo(REVOKE)).toHaveLength(1);
      expect(server.requests).toEqual([]);
      expect(db.rows.broker_connections).toEqual([]);
    });

    it('gives the access back when the mode cannot be asked for', async () => {
      server.http = (message, res) => { res.writeHead(500).end(); return true; };
      expect(await signIn()).toEqual({ broker: 'ibkr', result: 'failed' });
      expect(sentTo(REVOKE)).toHaveLength(1);
      expect(db.rows.broker_connections).toEqual([]);
    });

    it('stops at an answer from somebody else', async () => {
      expect(await signIn({ iss: 'https://api.other.test' })).toEqual({ broker: 'ibkr', result: 'failed' });
      expect(sentTo(TOKEN)).toEqual([]);
    });
  });
});

describe('listAccounts', () => {
  const list = async () => ibkr.listAccounts(ctx);
  const ACCOUNT = {
    id: 'ibkr', name: 'Interactive Brokers account', institution: 'Interactive Brokers', lastDigits: null, currency: 'SGD', totalValue: 2900.5, cash: 1305, buyingPower: null,
    isPaper: false, canTrade: true, reason: null, note: null,
  };
  const NO_AMOUNTS = { currency: null, totalValue: null, cash: null, note: 'Interactive Brokers did not give the cash and value just now. Refresh in a minute.' };

  it('has the one account of the connection, in its own currency', async () => {
    expect(await list()).toEqual([ACCOUNT]);
    expect(asked().toSorted()).toEqual(['get_account_balances', 'get_account_summary', 'get_flow_type']);
  });

  it.each(['', 'off', 'ON'])('takes no orders while drafts are "%s", and asks for the holdings only', async (value) => {
    vi.stubEnv('IBKR_DRAFTS', value);
    expect(await list()).toEqual([{ ...ACCOUNT, canTrade: false, reason: OFF }]);
    expect(asked().toSorted()).toEqual(['get_account_balances', 'get_account_summary']);
    expect(server.requests.filter(({ method }) => method === 'tools/list')).toEqual([]);
  });

  it.each(['mcp.read', 'mcp.read mcp.write'])('takes no orders with the rights "%s" where more are needed', async (scope) => {
    Object.assign(ctx.credentials, { scope, askedScope: scope });
    expect(await list()).toEqual([{ ...ACCOUNT, canTrade: false, reason: VIEW_ONLY }]);
    ctx.credentials.askedScope = DRAFTING;
    expect(await list()).toEqual([{ ...ACCOUNT, canTrade: false, reason: NOT_ALLOWED }]); // to connect again would not help
    vi.stubEnv('IBKR_DRAFT_SCOPES', scope === 'mcp.read' ? '' : scope);
    expect((await list())[0].canTrade).toBe(scope !== 'mcp.read');
  });

  describe('looks at what the server lists each time', () => {
    const CREATE = TOOLS.find(({ name }) => name === 'create_order_instruction').inputSchema;
    const { side: _side, ...noSide } = CREATE.properties;
    const withCreate = (inputSchema) => TOOLS.map((tool) => (tool.name === 'create_order_instruction' ? { ...tool, inputSchema } : tool));
    const withField = (field, schema) => withCreate({ ...CREATE, properties: { ...CREATE.properties, [field]: schema } });
    const without = (name) => TOOLS.filter((tool) => tool.name !== name);
    const HOLDINGS = ['get_account_positions', 'get_account_balances'];

    it.each([
      ...['get_flow_type', 'search_contracts', 'get_price_snapshot', 'get_order_instructions', 'create_order_instruction', 'delete_order_instruction'].map((name) => [`no ${name}`, without(name)]),
      ['no tools at all', []],
      ['a draft without a field', withCreate({ ...CREATE, properties: noSide })], ['a draft without fields', withCreate({ type: 'object' })],
      ['a draft that needs more', withCreate({ ...CREATE, required: ['side', 'account_id'] })],
      ['other words for the side', withField('side', { enum: ['B', 'S'] })], ['no market orders', withField('order_type', { enum: ['LIMIT'] })],
      ['no day orders', withField('time_in_force', { enum: ['GTC'] })],
    ])('and takes no orders with %s, and says that this is new only when it is', async (_name, tools) => {
      server.tools = tools;
      expect(await list()).toEqual([{ ...ACCOUNT, canTrade: false, reason: CHANGED }]);
      const holdings = TOOLS.filter(({ name }) => HOLDINGS.includes(name));
      server.tools = [...holdings, ...tools.filter(({ name }) => !HOLDINGS.includes(name))]; // without these nobody can connect
      ctx.credentials.toolHashes = (await ibkr.oauth.check(ctx.credentials)).toolHashes;
      expect(await list()).toEqual([{ ...ACCOUNT, canTrade: false, reason: NO_DRAFTS }]);
      delete ctx.credentials.toolHashes;
      expect(await list()).toEqual([{ ...ACCOUNT, canTrade: false, reason: NO_DRAFTS }]);
    });

    it('and takes no orders when nobody knows what the tools looked like', async () => {
      delete ctx.credentials.toolHashes;
      expect((await list())[0]).toMatchObject({ canTrade: false });
    });

    it('and the log names what is missing for drafts', async () => {
      delete ctx.credentials.toolHashes;
      server.tools = withField('side', { enum: ['B', 'S'] }).filter(({ name }) => name !== 'search_contracts');
      await list();
      expect(console.warn.mock.calls).toEqual([['Interactive Brokers does not take drafts from this site. Missing or changed tools:', 'search_contracts, create_order_instruction']]);
    });

    it.each([
      ['create_order_instruction', withField('quantity', { type: 'integer' })],
      ['get_account_positions', TOOLS.map((tool) => (tool.name === 'get_account_positions' ? { ...tool, inputSchema: { type: 'object', properties: { page: { type: 'integer' } } } } : tool))],
      ['get_order_instructions', TOOLS.map((tool) => (tool.name === 'get_order_instructions' ? { ...tool, outputSchema: { type: 'object' } } : tool))],
      ['get_account_summary, get_flow_type', without('get_account_summary').map((tool) => (tool.name === 'get_flow_type' ? { ...tool, outputSchema: { type: 'object' } } : tool))],
    ])('and takes no orders when %s has changed since the reader connected', async (names, tools) => {
      server.tools = tools;
      expect(await list()).toEqual([{ ...ACCOUNT, canTrade: false, reason: CHANGED }]);
      expect(console.warn.mock.calls).toEqual([['Drafts are off, because these tools of Interactive Brokers are not as they were at the last sign-in:', names]]);
    });

    it('and does not mind another order, or a change in what this site never calls', async () => {
      const reversed = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse().map(([key, one]) => [key, reversed(one)])) : value);
      server.tools = [...without('get_account_orders').map(reversed).reverse(), { name: 'get_news', inputSchema: { type: 'object' } }];
      expect((await list())[0]).toMatchObject({ canTrade: true });
    });
  });

  it('stops at the other mode', async () => {
    server.answers.get_flow_type = () => ({ flow_type: 'AUTONOMOUS' });
    await failsWith(list(), 'SIGN_IN_AGAIN', OTHER_MODE);
  });

  it('still has the account when drafts cannot be checked', async () => {
    server.answers.get_flow_type = lost;
    expect(await list()).toEqual([{ ...ACCOUNT, canTrade: false, reason: NOT_CHECKED }]);
  });

  it.each([
    ['a no', () => refusal('Not now.')], ['another shape', () => ({ balances: 'none' })], ['rows that are none', () => ({ balances: [null] })],
  ])('has no amounts after %s', async (_name, answer) => {
    server.answers.get_account_balances = answer;
    expect(await list()).toEqual([{ ...ACCOUNT, ...NO_AMOUNTS }]);
  });

  it.each([[{}], [{ currency: 5 }], [{ currency: 'BASE' }]])('has no amounts when the currency is not known (%j)', async (summary) => {
    server.answers.get_account_summary = () => summary;
    expect(await list()).toEqual([{ ...ACCOUNT, ...NO_AMOUNTS }]);
  });

  it('has null for what IBKR leaves out', async () => {
    server.answers.get_account_balances = () => ({ balances: [balance('USD'), { currency: 'BASE', cash_balance: 7, net_liquidation_value: null }] });
    expect(await list()).toEqual([{ ...ACCOUNT, totalValue: null, cash: 7 }]);
    server.answers.get_account_balances = () => ({ balances: [balance('USD')] });
    expect(await list()).toEqual([{ ...ACCOUNT, totalValue: null, cash: null }]);
  });

  it('asks for a new token, and not for less, when the token is refused', async () => {
    vi.stubEnv('IBKR_DRAFTS', '');
    server.http = (message, res) => { res.writeHead(401).end(); return true; };
    await expect(list()).rejects.toThrow(withCode('SIGN_IN_AGAIN'));
  });
});

describe('listPositions', () => {
  const list = () => ibkr.listPositions(ctx, 'ibkr');

  it('has stocks and funds in the spelling of this site, and counts the rest', async () => {
    server.answers.get_account_positions = () => ({
      positions: [
        position(), position({ contract_description: 'BRK B', position: 0.5, currency: 'USD', average_price: 400, market_price: 500, market_value: 250, unrealized_pnl: 50 }),
        position({ contract_description: 'TSLA', position: -2, average_price: 100, market_price: 150, market_value: -300, unrealized_pnl: -100 }),
        position({ contract_description: 'D05', currency: 'SGD', market_price: null, market_value: undefined, average_price: null, unrealized_pnl: undefined }),
        position({ contract_description: 'AAPL 18DEC26 200 C', asset_class: 'OPT' }), position({ asset_class: undefined }),
      ],
    });
    expect(await list()).toEqual({
      rows: [
        { symbol: 'AAPL', name: null, quantity: 5, averageCost: 180, price: 200, value: 1000, gain: 100, gainPercent: (100 / 900) * 100, currency: 'USD' },
        { symbol: 'BRK-B', name: null, quantity: 0.5, averageCost: 400, price: 500, value: 250, gain: 50, gainPercent: 25, currency: 'USD' },
        { symbol: 'TSLA', name: null, quantity: -2, averageCost: 100, price: 150, value: -300, gain: -100, gainPercent: -50, currency: 'USD' },
        { symbol: null, name: 'D05', quantity: 5, averageCost: null, price: null, value: null, gain: null, gainPercent: null, currency: 'SGD' },
      ],
      omitted: 2,
    });
    expect(asked()).toEqual(['get_account_positions']);
  });

  it('gives no symbol outside US dollars, where the same ticker can be another company', async () => {
    server.answers.get_account_positions = () => ({
      positions: [
        position({ contract_description: 'T', contract_id: 1 }), position({ contract_description: 'T', contract_id: 2, currency: 'CAD', position: 40 }),
        position({ contract_description: '700', contract_id: 3, currency: 'HKD' }), position({ contract_description: 'BRK B', contract_id: 4, currency: 'EUR' }),
        position({ contract_description: undefined, contract_id: 5, currency: 'EUR' }), ...[undefined, null, '', 700].map((odd) => position({ contract_description: odd, contract_id: 6 })),
      ],
    });
    const { rows, omitted } = await list();
    expect(rows.map(({ symbol, name, quantity, currency }) => [symbol, name, quantity, currency])).toEqual([
      ['T', null, 5, 'USD'], [null, 'T', 40, 'CAD'], [null, '700', 5, 'HKD'], [null, 'BRK B', 5, 'EUR'], [null, null, 5, 'EUR'],
      ...Array(4).fill([null, null, 5, 'USD']), // nothing says what these are
    ]);
    expect(omitted).toBe(0);
  });

  it('works while drafts are off', async () => {
    vi.stubEnv('IBKR_DRAFTS', '');
    expect((await list()).rows).toHaveLength(1);
  });

  describe('that is empty', () => {
    beforeEach(() => { server.answers.get_account_positions = () => ({ positions: [] }); });

    it('is believed when the balances have no stocks either', async () => {
      server.answers.get_account_balances = () => ({ balances: [balance('USD', { stock_market_value: null }), balance('BASE', { stock_market_value: 0 })] });
      expect(await list()).toEqual({ rows: [], omitted: 0 });
    });

    it.each([
      ['stocks', [balance('USD', { stock_market_value: 0 }), balance('BASE')]], ['no value for stocks', [balance('BASE', { stock_market_value: null })]],
      ['stocks in one currency', [balance('USD'), balance('BASE', { stock_market_value: 0 })]], ['no total', [balance('USD', { stock_market_value: 0 })]], ['nothing', []],
    ])('is not believed when the balances have %s', async (_name, balances) => {
      server.answers.get_account_balances = () => ({ balances });
      await failsWith(list(), 'UNREACHABLE', 'Interactive Brokers gave an empty list, but its balances do not confirm that this account holds nothing. Please try again.');
    });
  });

  it.each([[1], [['USD']], [{ a: 1 }], [''], [null]])('has no currency, and so no symbol, where IBKR gives something else than its name (%j)', async (currency) => {
    server.answers.get_account_positions = () => ({ positions: [position({ currency })] });
    expect((await list()).rows).toEqual([expect.objectContaining({ symbol: null, name: 'AAPL', currency: null })]);
  });

  it.each([[{}], [{ positions: null }], [{ positions: ['AAPL'] }], [{ holdings: [] }]])('that has another shape is none (%j)', async (answer) => {
    server.answers.get_account_positions = () => answer;
    await failsWith(list(), 'UNREACHABLE', AWAY);
  });
});

describe('listOrders', () => {
  const list = () => ibkr.listOrders(ctx, 'ibkr');

  it('has the drafts that wait for the reader, the newest first', async () => {
    drafts = [
      draft({ creation_time: '2026-12-22T23:59:55.690Z' }),
      draft({ id: '4418', symbol: 'BRK B', side: 'SELL', quantity: 1, order_type: 'MARKET', limit_price: undefined, creation_time: at(-MINUTE) }),
    ];
    const waiting = { status: 'waiting for you', filledQuantity: 0, averagePrice: null, canCancel: true };
    expect(await list()).toEqual([
      { id: '4418', symbol: 'BRK-B', side: 'sell', quantity: 1, type: 'market', limitPrice: null, submittedAt: at(-MINUTE), ...waiting },
      { id: '4400', symbol: 'AAPL', side: 'buy', quantity: 3, type: 'limit', limitPrice: 198.5, submittedAt: '2026-12-22T23:59:55.690Z', ...waiting },
    ]);
  });

  it('has 25 at most, and those without a time last', async () => {
    drafts = Array.from({ length: 30 }, (_, i) => draft({ id: String(i), creation_time: i ? at(i * SECOND) : 'soon' }));
    const orders = await list();
    expect(orders.map(({ id }) => id)).toEqual(Array.from({ length: 25 }, (_, i) => String(29 - i)));
    drafts = drafts.slice(0, 2);
    expect((await list()).map(({ id, submittedAt }) => [id, submittedAt])).toEqual([['1', at(SECOND)], ['0', null]]);
  });

  it.each([['drafts are off', () => vi.stubEnv('IBKR_DRAFTS', '')], ['the connection is for viewing', () => { ctx.credentials.scope = 'mcp.read'; }]])('has none and asks nothing when %s', async (_name, change) => {
    change();
    expect(await list()).toEqual([]);
    expect(server.requests).toEqual([]);
  });

  it.each([[1], [true], [['BUY']], [{ a: 1 }], [null], [undefined]])('has no word where IBKR gives something else than one (%j)', async (odd) => {
    drafts = [draft({ symbol: odd, side: odd, order_type: odd })];
    expect(await list()).toEqual([expect.objectContaining({ id: '4400', symbol: null, side: null, type: null })]);
  });

  it.each([[{}], [{ instructions: null }], [{ instructions: [{ symbol: 'AAPL' }] }], [{ instructions: [draft({ id: 4417 })] }]])('is not empty when the answer has another shape (%j)', async (answer) => {
    server.answers.get_order_instructions = () => answer;
    await failsWith(list(), 'UNREACHABLE', AWAY);
  });
});

describe('preview', () => {
  const preview = (order = LIMIT) => ibkr.preview(ctx, 'ibkr', order);

  it('has the stock as IBKR names it, and places nothing', async () => {
    server.answers.search_contracts = () => ({
      results: [listing({ country_code: 'MX', exchange: 'MEXI', underlying_contract_id: 1 }), listing({ symbol: 'AAPLX', underlying_contract_id: 2 }), listing()],
    });
    expect(await preview()).toEqual({
      instrument: { symbol: 'AAPL', name: 'APPLE INC', exchange: 'NASDAQ', currency: 'USD' }, price: 200.1, fees: null, warnings: [], expiresAt: null, ref: { contractId: AAPL },
    });
    expect(server.calls).toEqual([
      ['search_contracts', { query: 'AAPL' }], ['get_price_snapshot', { contract_id: AAPL, market_data_names: ['last', 'top_status'] }], ['get_account_balances', {}],
    ]);
  });

  it.each(['BRK B', 'BRK.B', 'BRK/B'])('asks for a share class as IBKR writes it, and knows %s again', async (symbol) => {
    server.answers.search_contracts = () => ({ results: [listing({ symbol, underlying_contract_id: 72063691 })] });
    expect((await preview({ ...LIMIT, symbol: 'BRK-B' })).instrument.symbol).toBe('BRK-B');
    expect(calls('search_contracts')).toEqual([{ query: 'BRK B' }]);
    expect(calls('get_price_snapshot')[0].contract_id).toBe(72063691);
  });

  it.each([
    ['nothing', []], ['another country only', [listing({ country_code: 'CA' })]], ['another ticker', [listing({ symbol: 'AAPL2' })]], ['options only', [listing({ sections: [{ security_type: 'OPT' }] })]],
    ['no kinds', [listing({ sections: undefined })]], ['no ID', [listing({ underlying_contract_id: undefined })]], ['an ID that is text', [listing({ underlying_contract_id: '265598' })]],
  ])('refuses when the search finds %s', async (_name, results) => {
    server.answers.search_contracts = () => ({ results });
    await failsWith(preview(), 'NOT_TRADABLE', 'Interactive Brokers found no US stock or fund AAPL.');
    expect(asked()).toEqual(['search_contracts']);
  });

  it('never chooses between two listings', async () => {
    server.answers.search_contracts = () => ({ results: [listing(), listing({ underlying_contract_id: 9, exchange: 'NYSE' })] });
    await failsWith(preview(), 'NOT_TRADABLE', 'Interactive Brokers found more than one US listing of AAPL, so this order cannot be drafted.');
  });

  it.each(['DELAYED', 'FROZEN', undefined])('says that the price may be delayed when its status is %s', async (status) => {
    server.answers.get_price_snapshot = () => ({ ...snapshot(), 'top-status': status && { status } });
    expect((await preview()).warnings).toEqual([DELAYED]);
  });

  it('says from when an old price is, and refuses it for a market order', async () => {
    server.answers.get_price_snapshot = () => snapshot({ ts: (NOW - 6 * MINUTE) / SECOND }, 'DELAYED');
    expect((await preview()).warnings).toEqual(['This price is from Dec 28, 2026, 9:54 AM in New York. The stock may cost more or less now.', DELAYED]);
    await failsWith(preview(MARKET), 'REFUSED', 'The last price for AAPL is from Dec 28, 2026, 9:54 AM in New York. That is too old for a market order. Use a limit order.');
  });

  it('asks once more when the first answer has no price', async () => {
    let count = 0;
    server.answers.get_price_snapshot = () => { count += 1; return count === 1 ? { 'top-status': { status: 'REALTIME' } } : snapshot(); };
    expect((await preview()).price).toBe(200.1);
    expect(pauses).toEqual([1000]);
  });

  it.each([
    ['no price at all', {}], ['no time', snapshot({ ts: undefined })], ['a time to come', snapshot({ ts: NOW })], ['no number', snapshot({ price: 'n/a' })], ['a price of 0', snapshot({ price: 0 })],
  ])('has no price with %s', async (_name, answer) => {
    server.answers.get_price_snapshot = () => answer;
    expect((await preview()).price).toBeNull();
    expect(calls('get_price_snapshot').length).toBeLessThanOrEqual(2);
  });
});

describe('borrowing', () => {
  const ways = [
    ['preview', (order) => ibkr.preview(ctx, 'ibkr', order)],
    ['checkFunds', (order) => ibkr.checkFunds(ctx, 'ibkr', order, { price: 200.1, ref: { contractId: AAPL } })],
  ];
  const NO_CASH = 'This order costs more than this account has in cash, which is $595.49. This site sends no orders with borrowed money.';

  describe.each(ways)('%s', (_name, check) => {
    it('lets an order pass that needs none, in US dollars', async () => {
      server.answers.get_account_balances = () => ({ balances: [balance('USD', { cash_balance: 595.5 }), balance('BASE', { cash_balance: 0 })] });
      await check(LIMIT);
      await check({ ...SELL, quantity: 5 });
      expect(asked().slice(-1)).toEqual(['get_account_positions']);
    });

    it('refuses to spend more US dollars than there are', async () => {
      server.answers.get_account_balances = () => ({ balances: [balance('USD', { cash_balance: 595.49 }), balance('BASE', { cash_balance: 90000 })] });
      await failsWith(check(LIMIT), 'REFUSED', NO_CASH);
    });

    it('wants 2% more for a market order, which can cost more than the last price', async () => {
      const have = (cash_balance) => { server.answers.get_account_balances = () => ({ balances: [balance('USD', { cash_balance }), balance('BASE', { cash_balance: 90000 })] }); };
      have(612.31); // 3 at $200.10 are $600.30, and 2% of that is $12.006
      await check(MARKET);
      have(612.3);
      await failsWith(check(MARKET), 'REFUSED',
        'This order may cost more than this account has in cash, which is $612.30. A market order can cost more than the last price, so this site counts 2% more for it. This site sends no orders with borrowed money.');
    });

    it.each([[[balance('BASE')]], [[balance('USD', { cash_balance: null })]]])('refuses to buy when the US dollars are not known', async (balances) => {
      server.answers.get_account_balances = () => ({ balances });
      await failsWith(check(LIMIT), 'REFUSED', 'The broker did not say how much cash this account has, so this order cannot be sent.');
    });

    it.each([['fewer', [position({ position: 2.9 })]], ['none', []], ['another listing of it', [position({ contract_id: 1 })]], ['a short position', [position({ position: -5 })]]])('refuses to sell with %s', async (_what, positions) => {
      server.answers.get_account_positions = () => ({ positions });
      await failsWith(check(SELL), 'REFUSED', 'This order sells more AAPL than this account holds. This site sells no borrowed shares.');
    });

    it('refuses to sell when the number of shares is not known', async () => {
      server.answers.get_account_positions = () => ({ positions: [position({ position: null })] });
      await failsWith(check(SELL), 'REFUSED', 'The broker did not say how much AAPL this account holds, so this order cannot be sent.');
    });

    it('refuses an answer of another shape', async () => {
      server.answers.get_account_positions = () => ({});
      await failsWith(check(SELL), 'UNREACHABLE', AWAY);
    });
  });
});

describe('latestPrice', () => {
  const latest = (contractId = AAPL) => ibkr.latestPrice(ctx, 'ibkr', { instrument: { symbol: 'AAPL' }, ref: { contractId } });

  it('has the price of the same stock', async () => {
    expect(await latest()).toBe(200.1);
    expect(asked()).toEqual(['search_contracts', 'get_price_snapshot']);
  });

  it('refuses an old one', async () => {
    server.answers.get_price_snapshot = () => snapshot({ ts: (NOW - 6 * MINUTE) / SECOND });
    await expect(latest()).rejects.toThrow(withCode('REFUSED', expect.stringContaining('too old for a market order')));
  });

  it('refuses when the ticker stands for something else now', async () => {
    await failsWith(latest(1), 'REFUSED', 'Interactive Brokers now finds something else for AAPL than you reviewed. Please review the order again.');
    expect(asked()).toEqual(['search_contracts']);
  });
});

describe('place', () => {
  const place = (order = LIMIT, contractId = AAPL) => ibkr.place(ctx, 'ibkr', order, { ref: { contractId } }, 'order-1', NOW + MINUTE);
  const DRAFTED = { status: 'drafted', brokerOrderId: '4417', url: PAGE, message: null };
  const created = () => calls('create_order_instruction');

  it('asks for the mode, the stock and the list, saves one draft with every field, and reads it back', async () => {
    expect(await place()).toEqual(DRAFTED);
    expect(asked()).toEqual(['get_flow_type', 'search_contracts', 'get_order_instructions', 'create_order_instruction', 'get_order_instructions']);
    expect(created()).toEqual([SENT]);
    expect(pauses).toEqual([]);
    expect(server.requests.filter(({ method }) => method === 'initialize')).toHaveLength(1);
  });

  it('still sends a draft at the last moment', async () => {
    server.answers.search_contracts = () => { vi.setSystemTime(NOW + MINUTE); return { results: [listing()] }; };
    expect(await place()).toEqual(DRAFTED);
  });

  it('gives a market order no limit', async () => {
    expect(await place({ ...MARKET, side: 'sell' })).toEqual(DRAFTED);
    expect(created()).toEqual([{ contract_id_ex: '265598', side: 'SELL', quantity: 3, order_type: 'MARKET', time_in_force: 'DAY' }]);
  });

  it.each([
    ['https://ibkr.com/x', true], ['https://portal.interactivebrokers.com/x', true], ['http://www.interactivebrokers.com/x', false], ['https://interactivebrokers.com.other.test/x', false],
    ['https://otheribkr.com/x', false], ['javascript:alert(1)', false], [undefined, false], [5, false],
  ])('opens the page %s: %j', async (url, isOpened) => {
    server.answers.create_order_instruction = saves({}, { id: '4417', url });
    expect(await place()).toEqual(isOpened ? { ...DRAFTED, url } : { ...DRAFTED, url: null, message: FIND_IT });
  });

  describe('saves nothing', () => {
    afterEach(() => {
      expect(created()).toEqual([]);
      expect(drafts.filter(({ id }) => id === '4417')).toEqual([]);
    });

    it('in the other mode', async () => {
      server.answers.get_flow_type = () => ({ flow_type: 'AUTONOMOUS' });
      await failsWith(place(), 'SIGN_IN_AGAIN', OTHER_MODE);
      expect(asked()).toEqual(['get_flow_type']);
    });

    it('while drafts are off', async () => {
      vi.stubEnv('IBKR_DRAFTS', '');
      await failsWith(place(), 'REFUSED', 'This site does not use that part of Interactive Brokers.');
    });

    it('for another stock than the reader saw', async () => {
      await failsWith(place(LIMIT, 1), 'REFUSED', 'Interactive Brokers now finds something else for AAPL than you reviewed. Please review the order again.');
    });

    it.each([
      ['the connection fails', () => { server.http = (message, res) => { res.destroy(); return true; }; }],
      ['the list of drafts cannot be read', () => { server.answers.get_order_instructions = () => asText('?'); }],
      ['the list of drafts has another shape', () => { server.answers.get_order_instructions = () => ({}); }],
      ['the time for it was over after the questions before it', () => { server.answers.search_contracts = () => { vi.setSystemTime(NOW + MINUTE + 1); return { results: [listing()] }; }; }],
    ])('when %s, and says so', async (_name, change) => {
      change();
      await failsWith(place(), 'REFUSED', NOTHING_SAVED);
    });

    it('when IBKR refuses to give the list', async () => {
      server.answers.get_order_instructions = () => refusal('Not permitted.');
      await failsWith(place(), 'REFUSED', 'Not permitted.');
    });

    it.each([[-9 * MINUTE], [0], [-10 * MINUTE], [NaN]])('when the same draft was saved in the last ten minutes, or nobody knows when (%d)', async (offset) => {
      drafts = [draft({ creation_time: Number.isNaN(offset) ? null : at(offset) })];
      await failsWith(place(), 'REFUSED', `The same order was saved as a draft in the last ten minutes, so nothing was saved now. ${FIND_IT}`);
    });
  });

  it.each([['an older one', { creation_time: at(-10 * MINUTE - 1) }], ['another one', { creation_time: at(-MINUTE), quantity: 4 }]])('is not stopped by %s', async (_name, change) => {
    drafts = [draft(change)];
    expect(await place()).toEqual(DRAFTED);
  });

  describe('when the draft is not what the reader confirmed', () => {
    const changes = [
      ['contract', { contract_id_ex: '265599@SMART' }], ['contract', { contract_id_ex: undefined }], ['side', { side: 'SELL' }], ['quantity', { quantity: 30 }], ['type', { order_type: 'MARKET' }],
      ['limit', { limit_price: 1985 }], ['limit', { limit_price: null }], ['duration', { tif: 'GTC' }], ['duration', { tif: undefined }],
    ];

    it.each(changes)('deletes it and refuses the order: another %s, %j', async (field, change) => {
      server.answers.create_order_instruction = saves(change);
      await failsWith(place(), 'REFUSED', 'Interactive Brokers saved something else than you confirmed, so this site deleted that draft. Nothing was ordered.');
      expect(calls('delete_order_instruction')).toEqual([{ id: '4417' }]);
      expect(drafts).toEqual([]);
      expect(created()).toHaveLength(1);
      expect(console.warn.mock.calls).toEqual([['Interactive Brokers saved a draft with something else than was sent:', field]]);
    });

    it('also when a market order has a limit', async () => {
      server.answers.create_order_instruction = saves({ limit_price: 5 });
      expect((await failure(place(MARKET))).code).toBe('REFUSED');
      expect(drafts).toEqual([]);
    });

    it('waits for the list when it still has the draft just after', async () => {
      server.answers.create_order_instruction = saves({ quantity: 30 });
      let last;
      server.answers.delete_order_instruction = () => { last = drafts; drafts = []; return {}; };
      server.answers.get_order_instructions = () => { const now = last ?? drafts; last = undefined; return { instructions: now }; };
      expect((await failure(place())).code).toBe('REFUSED');
      expect(pauses).toEqual([3000]);
    });

    it.each([
      ['IBKR refuses to delete it', () => { server.answers.delete_order_instruction = () => refusal('Not now.'); }],
      ['the answer is lost, whatever the list says', () => { server.answers.delete_order_instruction = () => { drafts = []; return lost(); }; }],
      ['it stays in the list', () => { server.answers.delete_order_instruction = () => ({}); }],
      ['the list cannot be read any more', () => {
        server.answers.delete_order_instruction = () => { server.answers.get_order_instructions = lost; return {}; };
      }],
    ])('is unknown, and has to be rejected there, when %s', async (_name, change) => {
      server.answers.create_order_instruction = saves({ quantity: 30 });
      change();
      expect(await place()).toEqual({
        status: 'unknown', brokerOrderId: '4417', url: PAGE,
        message: 'Interactive Brokers saved something else than you confirmed, and this site could not delete it. Reject this draft at Interactive Brokers, under Orders & Trades, AI Instructions.',
      });
      expect(created()).toHaveLength(1);
    });
  });

  describe('when the draft cannot be read back', () => {
    const SAVED = 'This draft was saved, but this site could not read it back. Compare it with your order before you submit it.';

    it('reads once more after a few seconds', async () => {
      let count = 0;
      server.answers.get_order_instructions = () => { count += 1; return { instructions: count === 3 ? drafts : [] }; }; // before it, just after it, later
      expect(await place()).toEqual(DRAFTED);
      expect(pauses).toEqual([3000]);
    });

    it.each([['has it not', () => ({ instructions: [] })], ['fails', lost]])('says so when the list %s', async (_name, answer) => {
      let count = 0;
      server.answers.get_order_instructions = () => { count += 1; return count === 1 ? { instructions: [] } : answer(); };
      expect(await place()).toEqual({ ...DRAFTED, message: SAVED });
      expect(count).toBe(3);
      expect(calls('delete_order_instruction')).toEqual([]);
    });
  });

  describe('when the answer is lost', () => {
    const NO_ANSWERS = [
      ['no answer', lost], ['a no', () => refusal('No trading permissions.')], ['text', () => asText('OK')], ['no ID', () => ({ url: PAGE })], ['an ID that is no text', () => ({ id: 4417, url: PAGE })],
    ];
    afterEach(() => expect(created()).toHaveLength(1));

    it.each(NO_ANSWERS)('finds the draft in the list after %s', async (_name, answer) => {
      server.answers.create_order_instruction = saves({ limit_price: '198.50', quantity: '3' }, answer);
      expect(await place()).toEqual({ ...DRAFTED, url: null, message: FIND_IT });
    });

    it('finds it when the clock of IBKR is up to two minutes behind', async () => {
      server.answers.create_order_instruction = saves({ creation_time: at(-2 * MINUTE) }, lost);
      expect(await place()).toEqual({ ...DRAFTED, url: null, message: FIND_IT });
    });

    it('finds it when the connection breaks', async () => {
      server.http = (message, res) => {
        if (message?.params?.name !== 'create_order_instruction') return false;
        server.calls.push([message.params.name, message.params.arguments]);
        saves()(message.params.arguments);
        res.destroy();
        return true;
      };
      expect(await place()).toEqual({ ...DRAFTED, url: null, message: FIND_IT });
    });

    it('finds it in the second list', async () => {
      server.answers.create_order_instruction = saves({}, lost);
      let count = 0;
      server.answers.get_order_instructions = () => { count += 1; return count === 2 ? lost() : { instructions: count === 3 ? drafts : [] }; };
      expect(await place()).toMatchObject({ status: 'drafted', brokerOrderId: '4417' });
      expect(pauses).toEqual([3000]);
    });

    it.each([
      ['is not there', () => { server.answers.create_order_instruction = lost; }],
      ['has other terms', () => { server.answers.create_order_instruction = saves({ quantity: 30 }, lost); }],
      ['is from before', () => { server.answers.create_order_instruction = saves({ creation_time: at(-2 * MINUTE - 1) }, lost); }],
      ['has no time', () => { server.answers.create_order_instruction = saves({ creation_time: undefined }, lost); }],
      ['was there already', () => {
        drafts = [draft({ creation_time: at(-11 * MINUTE) })];
        server.answers.create_order_instruction = () => { drafts[0].creation_time = at(0); return lost(); };
      }],
      ['cannot be read', () => {
        server.answers.create_order_instruction = () => { server.answers.get_order_instructions = lost; return lost(); };
      }],
    ])('is unknown when the draft in the list %s, and nothing is deleted', async (_name, change) => {
      change();
      expect(await place()).toEqual({ status: 'unknown', brokerOrderId: null, url: null, message: UNKNOWN });
      expect(pauses).toEqual([3000]);
      expect(calls('get_order_instructions')).toHaveLength(3);
      expect(calls('delete_order_instruction')).toEqual([]);
    });

    describe('because it is a no', () => {
      const no = () => refusal('{"code":-32400,"message":"No trading permissions.","data":null}');
      const SAID = { status: 'unknown', message: `${UNKNOWN} Interactive Brokers answered: No trading permissions.` };

      const LOOK = 'Look at Interactive Brokers under Orders & Trades, AI Instructions, before you review the order again.';
      it.each([
        ['with a reason', no, 'No trading permissions.'], ['with half a sentence', () => refusal('No permission'), 'No permission.'], ['without one', () => refusal(), 'The broker refused this and gave no reason.'],
      ])('is refused %s, when both lists have the drafts from before and no new one', async (_name, answer, message) => {
        drafts = [draft()];
        server.answers.create_order_instruction = answer;
        await failsWith(place(), 'REFUSED', `${message} ${LOOK}`);
        expect(calls('get_order_instructions')).toHaveLength(3); // before it, just after it, later
        expect(pauses).toEqual([3000]);
      });

      it.each([
        ['there is a new draft with other terms', () => { server.answers.create_order_instruction = saves({ quantity: 30 }, no); }],
        ['there is one from long before', () => { server.answers.create_order_instruction = saves({ creation_time: at(-HOUR) }, no); }],
        ['the lists have lost a draft from before', () => {
          drafts = [draft()];
          server.answers.create_order_instruction = () => { drafts = []; return no(); };
        }],
        ['one of the lists cannot be read', () => {
          let count = 0;
          server.answers.create_order_instruction = no;
          server.answers.get_order_instructions = () => { count += 1; return count === 2 ? lost() : { instructions: [] }; };
        }],
      ])('is still unknown when %s, and repeats what IBKR said', async (_name, change) => {
        change();
        expect(await place()).toMatchObject(SAID);
      });
    });
  });
});

describe('cancel', () => {
  const cancel = () => ibkr.cancel(ctx, 'ibkr', '4400');
  beforeEach(() => { drafts = [draft(), draft({ id: '4401' })]; });

  it('deletes one draft, and looks whether it is gone', async () => {
    await cancel();
    expect(server.calls).toEqual([['delete_order_instruction', { id: '4400' }], ['get_order_instructions', {}]]);
    expect(drafts.map(({ id }) => id)).toEqual(['4401']);
  });

  it('passes on what IBKR says', async () => {
    server.answers.delete_order_instruction = () => refusal('Instruction with id 1 does not exist');
    await failsWith(cancel(), 'REFUSED', 'Instruction with id 1 does not exist');
  });

  it.each([['still there', () => ({ instructions: drafts })], ['unreadable', lost]])('does not say that it is gone when the list is %s', async (_name, answer) => {
    server.answers.delete_order_instruction = () => ({});
    server.answers.get_order_instructions = answer;
    await failsWith(cancel(), 'UNREACHABLE', 'Interactive Brokers did not confirm that this draft is gone. Look there under Orders & Trades, AI Instructions, and reject it if it is still there.');
    expect(pauses).toEqual([3000]);
  });
});

describe('with the order service', () => {
  let db;
  const TYPED = { broker: 'ibkr', accountId: 'ibkr', symbol: 'aapl', side: 'buy', quantity: '3', type: 'limit', limitPrice: '198.5' };
  beforeEach(async () => {
    vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
    vi.stubEnv('BROKER_OWNER_IDS', USER.id);
    vi.stubEnv('LIVE_ORDERS', 'on');
    db = brokerTables();
    vi.spyOn(supabaseAdmin, 'from').mockImplementation(db.from);
    await saveConnection(USER.id, 'ibkr', { credentials: ctx.credentials, isPaper: false });
  });

  it('saves one draft for two confirms', async () => {
    const { id, ...previewed } = await previewOrder(USER, TYPED);
    expect(previewed).toMatchObject({ status: 'previewed', isPaper: false, instrument: { name: 'APPLE INC', exchange: 'NASDAQ' }, value: 595.5, warnings: [] });
    const outcome = { status: 'drafted', brokerOrderId: '4417', url: PAGE, message: null };
    await Promise.all([confirmOrder(USER, id), confirmOrder(USER, id)]);
    expect(await confirmOrder(USER, id)).toMatchObject(outcome);
    expect(calls('create_order_instruction')).toEqual([SENT]);
  });

  it('saves no draft after the minute that a confirmed order has, however short the last questions were', async () => {
    const { id } = await previewOrder(USER, TYPED);
    server.answers.get_account_summary = () => { vi.setSystemTime(NOW + 50 * SECOND); return { currency: 'SGD' }; }; // of the check of the account
    server.answers.search_contracts = () => { vi.setSystemTime(NOW + 61 * SECOND); return { results: [listing()] }; }; // 11 seconds later
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'refused', message: NOTHING_SAVED });
    expect(calls('create_order_instruction')).toEqual([]);
  });

  it('keeps what to do about a draft of unknown outcome', async () => {
    const { id } = await previewOrder(USER, TYPED);
    server.answers.create_order_instruction = lost;
    const message = expect.stringContaining('It is not known whether');
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'unknown', message });
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'unknown', message });
    expect(calls('create_order_instruction')).toHaveLength(1);
  });

  it('drafts nothing unless both switches are on', async () => {
    vi.stubEnv('LIVE_ORDERS', '');
    await failsWith(previewOrder(USER, TYPED), 'REFUSED', 'Real orders are switched off on this site.');
    vi.stubEnv('LIVE_ORDERS', 'on');
    vi.stubEnv('IBKR_DRAFTS', '');
    await failsWith(previewOrder(USER, TYPED), 'NOT_TRADABLE', OFF);
    expect(calls('search_contracts')).toEqual([]);
  });

  it('gives the access back when the mode has changed by the time of a draft', async () => {
    const { id } = await previewOrder(USER, TYPED);
    let count = 0;
    server.answers.get_flow_type = () => { count += 1; return { flow_type: count === 1 ? 'REVIEW_AND_APPROVE' : 'AUTONOMOUS' }; };
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'refused', message: OTHER_MODE });
    expect(calls('create_order_instruction')).toEqual([]);
    expect(sentTo(REVOKE)).toEqual([{ token: 'test-refresh-1', token_type_hint: 'refresh_token', client_id: 'client-1' }]);
    expect(db.rows.broker_connections).toEqual([expect.objectContaining({ needs_sign_in: true })]);
  });

  it('gives the access back without asking for a new token first when the accounts are in the other mode', async () => {
    server.answers.get_flow_type = () => ({ flow_type: 'AUTONOMOUS' });
    await failsWith((await openBroker(USER.id, 'ibkr')).ask('listAccounts'), 'SIGN_IN_AGAIN', OTHER_MODE);
    expect([sentTo(TOKEN), sentTo(REVOKE)]).toEqual([[], [expect.objectContaining({ token: 'test-refresh-1' })]]);
    expect(db.rows.broker_connections).toEqual([expect.objectContaining({ needs_sign_in: true })]);
  });
});
