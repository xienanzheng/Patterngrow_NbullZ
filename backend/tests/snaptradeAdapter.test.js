import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import snaptrade from '../brokers/snaptrade.js';

const SECRETS = /test-client|test-consumer|clientId=|redeemToken|test-link/;
const CONNECTION_ID = '00000000-0000-4000-8000-00000000000c';
const ACCOUNT_ID = '00000000-0000-4000-8000-00000000000a';
const STOCK_ID = '00000000-0000-4000-8000-000000000005';
const OTHER_ID = '00000000-0000-4000-8000-000000000006';
const USD_ID = '00000000-0000-4000-8000-00000000000d';
const ORDER_ID = '00000000-0000-4000-8000-000000000001';
const HOME = `/accounts/${ACCOUNT_ID}`;
const [PARTNERS, CONNECTIONS, ACCOUNTS] = ['GET /snapTrade/partners', 'GET /authorizations', 'GET /accounts/all'];
const [BALANCES, POSITIONS, ORDERS] = [`GET ${HOME}/balances/v2`, `GET ${HOME}/positions/all`, `GET ${HOME}/orders/recent`];
const [SEARCH, ANY_SEARCH, QUOTES] = [`POST ${HOME}/symbols`, 'POST /symbols', `GET ${HOME}/quotes`];
const [IMPACT, PLACE, CANCEL, LOGIN] = ['POST /trade/impact', 'POST /trade/place', `POST ${HOME}/trading/cancel`, 'POST /snapTrade/login'];

const LIMIT = { symbol: 'AAPL', side: 'buy', quantity: 2, type: 'limit', limitPrice: 150.25 };
const MARKET = { ...LIMIT, type: 'market', limitPrice: null };
const PREVIEW = { instrument: { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', currency: 'USD' }, price: 150.31, fees: 0, ref: { universalSymbolId: STOCK_ID } };
const DELAYED = 'This price may be delayed.';
const NOT_CHECKED = "SnapTrade could not check this order with your broker. The value is this site's own estimate.";
const MISMATCH = "Your broker's answer does not match what you confirmed. Check this order in your broker's app now.";
const AWAY = 'The broker could not be reached. Please try again.';
const UNKNOWN = "The broker did not confirm this order. It may have been placed, so check the broker's own app.";

const partner = (change) => ({ can_access_trades: true, allowed_brokerages: [{ slug: 'SANDBOX' }, { slug: 'WEBULL' }], ...change });
const connection = ({ brokerage, ...change } = {}) => ({
  id: CONNECTION_ID, name: 'Connection-1', type: 'trade', disabled: false, disabled_date: null, ...change,
  brokerage: { id: 'b-1', slug: 'WEBULL', name: 'Webull', display_name: 'Webull', enabled: true, allows_trading: true, ...brokerage },
});
const account = (change) => ({
  kind: 'investment', id: ACCOUNT_ID, connection_id: CONNECTION_ID, status: 'open', display_name: 'Individual', masked_account_number: '****8443',
  institution_account_id: '54950000', raw_type: 'Margin', cash_or_margin: 'margin', is_paper: false, net_value: { amount: 1, currency: 'USD' }, ...change,
});
const BALANCE = {
  account_id: ACCOUNT_ID, cash_or_margin: 'cash', net_value: { amount: '84213.55', currency: 'USD' },
  cash: [{ currency: 'CAD', amount: '7.00' }, { currency: 'USD', amount: '1500.25' }], buying_power: [{ currency: 'USD', amount: '1200.00', basis: 'settled' }], margin: null,
};
const found = (change) => ({
  id: STOCK_ID, symbol: 'AAPL', raw_symbol: 'AAPL', description: 'Apple Inc.', currency: { id: USD_ID, code: 'USD', name: 'US Dollar' },
  exchange: { id: 'e-1', code: 'NASDAQ', mic_code: 'XNAS', name: 'NASDAQ', suffix: null }, type: { id: 't-1', code: 'cs', description: 'Common Stock' }, ...change,
});
const position = ({ kind = 'stock', ...change } = {}) => ({
  instrument: { kind, id: 'i-1', symbol: 'AAPL', raw_symbol: 'AAPL', description: 'Apple Inc.', currency: 'USD', exchange: 'XNAS' },
  units: '10.5', price: '124', cost_basis: '100', currency: 'USD', ...change,
});
const named = (symbol, kind, description) => ({ kind, id: 'i-2', symbol, raw_symbol: symbol, description, currency: 'USD' });
const quote = (change) => ({ symbol: { id: STOCK_ID, symbol: 'AAPL' }, last_trade_price: 150.31, bid_price: 150.3, ask_price: 150.32, bid_size: 260, ask_size: 344, ...change });
const impact = ({ trade, ...change } = {}) => ({
  trade: {
    id: 'trade-1', account: ACCOUNT_ID, order_type: 'Limit', time_in_force: 'Day', action: 'BUY', units: 2, price: 150.25,
    symbol: { universal_symbol_id: STOCK_ID, currency: { id: USD_ID, code: 'USD', name: 'US Dollar' } }, ...trade,
  },
  trade_impacts: [{ account: ACCOUNT_ID, currency: USD_ID, remaining_cash: 1199.75, estimated_commission: 0, forex_fees: null, ...change }],
});
const placed = (change) => ({
  brokerage_order_id: 'b-order-1', status: 'PENDING', universal_symbol: { id: STOCK_ID, symbol: 'AAPL', raw_symbol: 'AAPL' }, option_symbol: null, action: 'BUY',
  total_quantity: '2', open_quantity: '2', canceled_quantity: '0', filled_quantity: '0', execution_price: null, limit_price: '150.25', stop_price: null,
  order_type: 'Limit', time_in_force: 'Day', time_placed: '2026-12-28T15:00:01.000Z', ...change,
});
/** One of the list of orders. */
const order = (change) => ({
  brokerage_order_id: 'b-order-1', status: 'PENDING', order_type: { kind: 'limit', limit_price: '150.25' }, time_in_force: 'DAY', total_quantity: '10',
  filled_quantity: '4', canceled_quantity: '0', open_quantity: '6', execution_price: '150.2', time_placed: '2026-12-28T15:00:01.000Z',
  legs: [{ leg_id: null, instrument: { kind: 'stock', id: 'i-1', symbol: 'BRK.B', raw_symbol: 'BRK.B' }, action: 'SELL', total_quantity: '10' }], ...change,
});

const json = (body, status = 200) => () => new Response(JSON.stringify(body), { status });
const timeout = () => { throw new DOMException('aborted: clientId=test-client', 'TimeoutError'); };
const withCode = (code, message) => expect.objectContaining(message ? { code, message } : { code });
const failure = async (promise) => {
  const error = await promise.then(() => null, (thrown) => thrown);
  expect(error).toMatchObject({ code: expect.any(String), message: expect.any(String) });
  expect(`${error.message} ${JSON.stringify(error.cause)}`).not.toMatch(SECRETS);
  return error;
};

let clients = 0;
let ctx; // another client in each test, because balances and positions are kept
let answers; // what each address gives
const requests = () => fetch.mock.calls.map(([url, { method, body }]) => {
  const { pathname, searchParams } = new URL(url);
  const query = Object.fromEntries([...searchParams].filter(([name]) => name !== 'clientId' && name !== 'timestamp'));
  return [`${method} ${pathname}`, ...(Object.keys(query).length ? [query] : []), ...(body === undefined ? [] : [JSON.parse(body)])];
});
const asked = (address) => requests().filter(([one]) => one === address).length;
const newClient = () => {
  clients += 1;
  return { credentials: { clientId: `test-client-${clients}`, consumerKey: 'test-consumer-key' }, isPaper: false, save: vi.fn() };
};

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-28T15:00:00Z'), toFake: ['Date'] });
  ctx = newClient();
  answers = {
    [PARTNERS]: json(partner()), [CONNECTIONS]: json([connection()]), [ACCOUNTS]: json({ results: [account()] }), [BALANCES]: json(BALANCE),
    [POSITIONS]: json({ results: [] }), [ORDERS]: json({ results: [] }), [SEARCH]: json([found()]), [QUOTES]: json([quote()]), [IMPACT]: json(impact()),
    [PLACE]: json(placed()), [CANCEL]: json({ brokerage_order_id: 'b-order-1', raw_response: null }),
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, { method }) => {
    const address = `${method} ${new URL(url).pathname}`;
    if (!answers[address]) throw new Error(`No answer for ${address}`);
    return answers[address]();
  });
  for (const method of ['log', 'info', 'warn', 'error']) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  for (const method of ['log', 'info', 'warn', 'error']) expect(JSON.stringify(console[method].mock.calls)).not.toMatch(SECRETS);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('says what a reader has to enter, and what to agree to', () => {
  expect(snaptrade).toMatchObject({
    id: 'snaptrade', name: 'SnapTrade', kind: 'keys',
    fields: [{ name: 'clientId', label: 'Client ID', secret: false }, { name: 'consumerKey', label: 'Consumer key', secret: true }],
    terms: { text: expect.stringContaining('End User Terms'), url: 'https://snaptrade.com/terms-and-conditions' },
  });
});

describe('verify', () => {
  it('asks who the key belongs to', async () => {
    expect(await snaptrade.verify(ctx.credentials)).toEqual({ isPaper: false, label: 'SnapTrade' });
    expect(requests()).toEqual([[PARTNERS]]);
  });

  it.each([400, 401, 403])('refuses keys that SnapTrade does not know (%i)', async (status) => {
    answers[PARTNERS] = json({ default_detail: 'Unable to verify signature sent', default_code: 1076 }, status);
    expect(await failure(snaptrade.verify(ctx.credentials))).toEqual(withCode('REFUSED', 'SnapTrade did not accept these keys. Check the client ID and the consumer key.'));
  });

  it.each([
    [timeout, 'UNREACHABLE'], [json({}, 500), 'UNREACHABLE'], [json({}, 429), 'RATE_LIMITED'],
  ])('does not call the keys wrong when there is no answer', async (answer, code) => {
    answers[PARTNERS] = answer;
    expect(await failure(snaptrade.verify(ctx.credentials))).toEqual(withCode(code));
  });
});

describe('listAccounts', () => {
  const list = () => snaptrade.listAccounts(ctx);

  it('has every investment account with its current balance, and no bank account', async () => {
    answers[ACCOUNTS] = json({ results: [account(), account({ kind: 'bank', id: 'bank-1' }), account({ kind: 'credit', id: 'credit-1' })] });
    expect(await list()).toEqual([{
      id: ACCOUNT_ID, name: 'Individual', institution: 'Webull', lastDigits: '8443', currency: 'USD', totalValue: 84213.55, cash: 1500.25, buyingPower: 1200,
      isPaper: false, canTrade: true, reason: null, note: null, reconnect: null,
    }]);
    expect(requests()).toEqual([[PARTNERS], [CONNECTIONS], [ACCOUNTS], [BALANCES]]);
  });

  it('can trade when SnapTrade does not say whether the account is open', async () => {
    answers[ACCOUNTS] = json({ results: [account({ status: undefined })] });
    expect(await list()).toEqual([expect.objectContaining({ canTrade: true, reason: null })]);
  });

  const [NO_KEY, NOT_HERE] = ['Your SnapTrade key cannot place orders.', 'Your SnapTrade key cannot place orders at this brokerage.'];
  const AGAIN = 'This brokerage has to be connected again.';
  const VIEWING = 'This brokerage was connected for viewing only.';
  const VIEW_ONLY = 'SnapTrade can only view accounts at this brokerage.';
  const CLOSED = 'This account is closed or not available.';
  it.each([
    [NO_KEY, null, { partner: { can_access_trades: false } }],
    [NO_KEY, null, { partner: { can_access_trades: undefined } }],
    ['Your SnapTrade key cannot read recent orders, so this site cannot check an order before sending it.', null, { partner: { can_access_orders: false } }],
    [NOT_HERE, null, { partner: { allowed_brokerages: [{ slug: 'SANDBOX' }] } }],
    [NOT_HERE, null, { partner: { allowed_brokerages: undefined } }],
    [AGAIN, CONNECTION_ID, { connection: { disabled: true, disabled_date: '2026-12-20T10:00:00Z' } }],
    [AGAIN, CONNECTION_ID, { connection: { disabled: undefined } }],
    [AGAIN, null, { connection: { id: 'another-connection' } }],
    [VIEWING, CONNECTION_ID, { connection: { type: 'read' } }],
    [VIEWING, null, { connection: { type: 'read', brokerage: { allows_trading: false } } }], // connecting again would not help
    [VIEW_ONLY, null, { connection: { brokerage: { allows_trading: null } } }],
    [VIEW_ONLY, null, { connection: { brokerage: { allows_trading: false } } }],
    [CLOSED, null, { account: { status: 'closed' } }],
    // the first that fails
    [NO_KEY, CONNECTION_ID, { partner: { can_access_trades: false }, connection: { disabled: true }, account: { status: 'closed' } }],
    [AGAIN, CONNECTION_ID, { connection: { disabled: true, type: 'read', brokerage: { allows_trading: false } } }],
  ])('says "%s", and whether connecting again helps (%j), after %j', async (reason, reconnect, change) => {
    answers[PARTNERS] = json(partner(change.partner));
    answers[CONNECTIONS] = json([connection(change.connection)]);
    answers[ACCOUNTS] = json({ results: [account(change.account)] });
    expect(await list()).toEqual([expect.objectContaining({ canTrade: false, reason, reconnect, totalValue: 84213.55 })]);
  });

  it('knows a practice account', async () => {
    answers[ACCOUNTS] = json({ results: [account({ is_paper: true }), account({ is_paper: undefined })] });
    expect((await list()).map(({ isPaper }) => isPaper)).toEqual([true, false]);
  });

  it('leaves unknown what SnapTrade does not say', async () => {
    answers[ACCOUNTS] = json({ results: [account({ display_name: null, masked_account_number: null })] });
    answers[BALANCES] = json({ net_value: { amount: null, currency: 'USD' }, cash: [{ currency: 'CAD', amount: '7.00' }], buying_power: null });
    expect(await list()).toEqual([expect.objectContaining({ name: 'Webull', lastDigits: null, currency: 'USD', totalValue: null, cash: null, buyingPower: null, note: null })]);
  });

  const CAD = { currency: 'CAD', amount: '7.00' };
  const EUR = { currency: 'EUR', amount: '8.00' };
  it.each([
    ['US dollars', [CAD, { currency: 'USD', amount: '1500.25' }], 'USD', 1500.25], ['the only currency there is', [CAD], 'CAD', 7],
    ['no currency when there are several others', [CAD, EUR], null, null], ['no currency when there is none', [], null, null], ['no currency when there is no list', null, null, null],
  ])('without a total takes %s from the cash', async (_name, cash, currency, amount) => {
    answers[BALANCES] = json({ net_value: null, cash, buying_power: null });
    expect(await list()).toEqual([expect.objectContaining({ currency, totalValue: null, cash: amount, note: null })]);
  });

  it('gives a total without a currency none from the cash, because it may be another one', async () => {
    answers[BALANCES] = json({ ...BALANCE, net_value: { amount: '900', currency: null } });
    expect(await list()).toEqual([expect.objectContaining({ currency: null, totalValue: 900, cash: null })]);
  });

  it('still has the account when its balance cannot be read, says so, and has the reason in the log', async () => {
    answers[BALANCES] = json({ detail: 'Request was throttled.', code: 'throttled' }, 429);
    expect(await list()).toEqual([expect.objectContaining({ id: ACCOUNT_ID, currency: null, totalValue: null, cash: null, buyingPower: null, canTrade: true, reason: null, note: 'SnapTrade did not give the cash and value just now. Refresh in a minute.' })]);
    expect(console.warn.mock.calls).toEqual([['Broker error RATE_LIMITED:', 'HTTP 429, code throttled']]);
  });

  it.each([
    [ACCOUNTS, [account()]], [ACCOUNTS, { results: null }], [CONNECTIONS, { results: [connection()] }],
  ])('does not take another shape from %s for an empty list', async (address, body) => {
    answers[address] = json(body);
    expect(await failure(list())).toEqual(withCode('UNREACHABLE', AWAY));
  });
});

describe('listPositions', () => {
  it('has stocks, funds and depositary receipts, and counts the rest', async () => {
    answers[POSITIONS] = json({
      results: [
        position(), position({ kind: 'option' }), position({ instrument: named('BRK.B', 'etf', 'Berkshire'), units: '-3', price: '90', cost_basis: '100' }),
        position({ kind: 'crypto' }), position({ instrument: { kind: 'stock' } }), position({ instrument: named('TSM', 'adr', null), price: null, cost_basis: null }),
      ],
    });
    expect(await snaptrade.listPositions(ctx, ACCOUNT_ID)).toEqual({
      rows: [
        { symbol: 'AAPL', name: 'Apple Inc.', quantity: 10.5, averageCost: 100, price: 124, value: 1302, gain: 252, gainPercent: 24, currency: 'USD' },
        // Sold short at 100, now at 90.
        { symbol: 'BRK-B', name: 'Berkshire', quantity: -3, averageCost: 100, price: 90, value: -270, gain: 30, gainPercent: 10, currency: 'USD' },
        { symbol: 'TSM', name: null, quantity: 10.5, averageCost: null, price: null, value: null, gain: null, gainPercent: null, currency: 'USD' },
      ],
      omitted: 3,
    });
    expect(requests()).toEqual([[POSITIONS]]);
  });

  it('gives a holding listed abroad its name and no symbol, because VOD.L is no share class of a US stock', async () => {
    const abroad = (symbol, raw_symbol, currency, description) => position({ instrument: { ...named(symbol, 'stock', description), raw_symbol }, currency });
    answers[POSITIONS] = json({ results: [
      abroad('VOD.L', 'VOD', 'GBP', 'Vodafone Group'), abroad('BRK.B', 'BRK.B', 'USD', 'Berkshire Hathaway Inc. Class B'), abroad('VUSD.L', 'VUSD', 'USD', 'Vanguard S&P 500 UCITS ETF'),
      abroad('T', 'T', 'CAD', null), abroad('AAPL', 'AAPL', undefined, 'Apple Inc.'),
      position({ instrument: { ...named('MSFT', 'stock', 'Microsoft Corp.'), currency: undefined }, currency: null }),
    ] });
    expect((await snaptrade.listPositions(ctx, ACCOUNT_ID)).rows.map(({ symbol, name, currency }) => [symbol, name, currency])).toEqual([
      [null, 'Vodafone Group', 'GBP'], ['BRK-B', 'Berkshire Hathaway Inc. Class B', 'USD'], [null, 'Vanguard S&P 500 UCITS ETF', 'USD'], [null, 'T', 'CAD'], ['AAPL', 'Apple Inc.', null], [null, 'Microsoft Corp.', null],
    ]);
  });

  it('gives no percentage of a cost of nothing', async () => {
    answers[POSITIONS] = json({ results: [position({ cost_basis: '0' })] });
    expect((await snaptrade.listPositions(ctx, ACCOUNT_ID)).rows).toEqual([expect.objectContaining({ averageCost: 0, gain: 1302, gainPercent: null })]);
  });

  it('does not take another answer for an empty list', async () => {
    answers[POSITIONS] = json({ detail: 'busy' });
    expect(await failure(snaptrade.listPositions(ctx, ACCOUNT_ID))).toEqual(withCode('UNREACHABLE'));
  });
});

describe('listOrders', () => {
  const list = () => snaptrade.listOrders(ctx, ACCOUNT_ID);

  it('reads the live orders, also those that are not filled', async () => {
    const older = order({ brokerage_order_id: 'b-order-2', order_type: { kind: 'market' }, execution_price: null, time_placed: '2026-12-28T14:00:00Z' });
    answers[ORDERS] = json({ results: [order(), older] });
    expect(await list()).toEqual([{
      id: 'b-order-1', symbol: 'BRK-B', side: 'sell', quantity: 10, type: 'limit', limitPrice: 150.25, status: 'open', filledQuantity: 4, averagePrice: 150.2,
      submittedAt: '2026-12-28T15:00:01.000Z', canCancel: true,
    }, expect.objectContaining({ id: 'b-order-2', type: 'market', limitPrice: null, averagePrice: null })]);
    expect(requests()).toEqual([[ORDERS, { only_executed: 'false' }]]);
  });

  it('has the newest 25 first, and before them those without a time, which may be new', async () => {
    const at = (minute) => order({ brokerage_order_id: `o-${minute}`, time_placed: new Date(Date.UTC(2026, 11, 28, 14, minute)).toISOString() });
    answers[ORDERS] = json({ results: [...Array.from({ length: 30 }, (_, minute) => at(minute)), order({ brokerage_order_id: 'no-time', time_placed: null })] });
    const orders = await list();
    expect(orders).toHaveLength(25);
    expect(orders.slice(0, 3).map(({ id }) => id)).toEqual(['no-time', 'o-29', 'o-28']);
  });

  it('has the others too when one is not of a stock', async () => {
    const option = order({ legs: [{ instrument: { kind: 'option', symbol: 'AAPL  270115C00200000' }, action: 'SELL_TO_OPEN' }] });
    answers[ORDERS] = json({ results: [option, order({ legs: [], order_type: null, time_placed: undefined }), order()] });
    expect((await list()).map(({ symbol, side, type, submittedAt }) => [symbol, side, type, submittedAt])).toEqual([
      [null, null, null, null], ['AAPL  270115C00200000', 'sell', 'limit', '2026-12-28T15:00:01.000Z'], ['BRK-B', 'sell', 'limit', '2026-12-28T15:00:01.000Z'],
    ]);
  });

  it.each([
    ...['NONE', 'PENDING', 'ACCEPTED', 'QUEUED', 'TRIGGERED', 'ACTIVATED', 'PENDING_RISK_REVIEW', 'CONTINGENT_ORDER'].map((status) => [status, 'open', true]),
    ['PARTIAL', 'partly filled', true], ['PARTIALLY_EXECUTED', 'partly filled', true], ['AWAITING_USER_APPROVAL', 'waiting for you', false], ['EXECUTED', 'filled', false],
    ['CANCELED', 'cancelled', false], ['PARTIAL_CANCELED', 'cancelled', false], ['REJECTED', 'rejected', false], ['FAILED', 'rejected', false], ['EXPIRED', 'expired', false],
    ...['CANCEL_PENDING', 'REPLACE_PENDING', 'REPLACED', 'STOPPED', 'SUSPENDED', 'SOMETHING_NEW', undefined].map((status) => [status, 'other', false]),
  ])('calls the status %s "%s"', async (status, ours, canCancel) => {
    answers[ORDERS] = json({ results: [order({ status })] });
    expect(await list()).toEqual([expect.objectContaining({ status: ours, canCancel })]);
  });

  it('says when the brokerage has no such list', async () => {
    answers[ORDERS] = json({ error: 'The orders endpoint is not yet implemented for brokerage some-brokerage' }, 501);
    expect(await failure(list())).toEqual(withCode('REFUSED', 'The orders endpoint is not yet implemented for brokerage some-brokerage'));
    answers[ORDERS] = json([order()]);
    expect(await failure(list())).toEqual(withCode('UNREACHABLE'));
  });
});

describe('what is kept for a minute', () => {
  const readAll = async (one = ctx) => {
    await snaptrade.listAccounts(one);
    await snaptrade.listPositions(one, ACCOUNT_ID);
    await snaptrade.listOrders(one, ACCOUNT_ID);
  };
  const counts = () => [BALANCES, POSITIONS, ORDERS, CONNECTIONS].map(asked);

  it('is balances and positions, never orders or whether an account can trade', async () => {
    await readAll();
    vi.setSystemTime(Date.now() + 59_999);
    await readAll();
    expect(counts()).toEqual([1, 1, 2, 2]);
    vi.setSystemTime(Date.now() + 1);
    await readAll();
    expect(counts()).toEqual([2, 2, 3, 3]);
  });

  it('is never what another client ID or another account had', async () => {
    await readAll();
    answers[BALANCES] = json({ ...BALANCE, net_value: { amount: '5', currency: 'USD' } });
    expect(await snaptrade.listAccounts(newClient())).toEqual([expect.objectContaining({ totalValue: 5 })]);
    expect(await snaptrade.listAccounts(ctx)).toEqual([expect.objectContaining({ totalValue: 84213.55 })]);
    answers[ACCOUNTS] = json({ results: [account(), account({ id: 'other-account' })] });
    answers['GET /accounts/other-account/balances/v2'] = json({ ...BALANCE, net_value: { amount: '6', currency: 'USD' } });
    expect((await snaptrade.listAccounts(ctx)).map(({ totalValue }) => totalValue)).toEqual([84213.55, 6]);
  });

  it.each([
    ['placed', () => snaptrade.place(ctx, ACCOUNT_ID, LIMIT, PREVIEW, ORDER_ID)],
    ['placed without an answer', () => { answers[PLACE] = timeout; return failure(snaptrade.place(ctx, ACCOUNT_ID, LIMIT, PREVIEW, ORDER_ID)); }],
    ['cancelled', () => snaptrade.cancel(ctx, ACCOUNT_ID, 'b-order-1')],
  ])('is read again after an order was %s', async (_name, change) => {
    const other = newClient();
    await readAll();
    await readAll(other);
    await change();
    await readAll();
    expect(counts().slice(0, 2)).toEqual([3, 3]);
    await readAll(other);
    expect(counts().slice(0, 2)).toEqual([3, 3]); // nothing changed there
  });

  it('is not what was asked before the order and answered after it', async () => {
    let answerLate;
    fetch.mockImplementationOnce(() => new Promise((resolve) => { answerLate = () => resolve(json({ results: [] })()); }));
    const early = snaptrade.listPositions(ctx, ACCOUNT_ID);
    await snaptrade.place(ctx, ACCOUNT_ID, LIMIT, PREVIEW, ORDER_ID);
    answerLate();
    await early;
    await snaptrade.listPositions(ctx, ACCOUNT_ID);
    expect(asked(POSITIONS)).toBe(2);
  });

  it('is no failure', async () => {
    answers[POSITIONS] = json({}, 503);
    expect(await failure(snaptrade.listPositions(ctx, ACCOUNT_ID))).toEqual(withCode('UNREACHABLE'));
    answers[POSITIONS] = json({ results: [] });
    expect(await snaptrade.listPositions(ctx, ACCOUNT_ID)).toEqual({ rows: [], omitted: 0 });
  });
});

describe('preview', () => {
  const preview = (order = LIMIT) => snaptrade.preview(ctx, ACCOUNT_ID, order);
  const LEFT = 'After this order, this account would have about $1,199.75 in cash.';

  it('finds the stock, its price and the fee, and places nothing', async () => {
    expect(await preview()).toEqual({
      instrument: { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', currency: 'USD' }, price: 150.31, fees: 0, warnings: [DELAYED, LEFT], expiresAt: null,
      ref: { universalSymbolId: STOCK_ID },
    });
    expect(requests()).toEqual([
      [SEARCH, { substring: 'AAPL' }],
      [QUOTES, { symbols: STOCK_ID }],
      [IMPACT, { account_id: ACCOUNT_ID, action: 'BUY', universal_symbol_id: STOCK_ID, order_type: 'Limit', time_in_force: 'Day', price: 150.25, units: 2 }],
    ]);
  });

  it('names no price for a market order, and does not compare one', async () => {
    answers[POSITIONS] = json({ results: [position()] });
    answers[IMPACT] = json(impact({ trade: { order_type: 'Market', action: 'SELL', price: 149 } }));
    expect(await preview({ ...MARKET, side: 'sell' })).toMatchObject({
      price: 150.31, fees: 0,
      warnings: [DELAYED, 'SnapTrade gives no time with this price, so an old price or a halted stock cannot be seen. A limit order is safer.', LEFT],
    });
    expect(requests()[3]).toEqual([IMPACT, { account_id: ACCOUNT_ID, action: 'SELL', universal_symbol_id: STOCK_ID, order_type: 'Market', time_in_force: 'Day', units: 2 }]);
  });

  it.each(['cs', 'et', 'ad'])('takes the type %s, and only the listing in US dollars', async (code) => {
    answers[SEARCH] = json([
      found({ id: 'mx', symbol: 'AAPL.MX', currency: { code: 'MXN' } }), found({ type: { code } }), found({ id: 'long', symbol: 'AAPLX', raw_symbol: 'AAPLX' }),
      found({ id: 'cad', currency: { code: 'CAD' } }), found({ id: 'warrant', type: { code: 'wt' } }),
    ]);
    expect((await preview()).ref).toEqual({ universalSymbolId: STOCK_ID });
  });

  it('asks for a share class with a dot, and has it back with a hyphen', async () => {
    answers[SEARCH] = json([
      found({ id: 'brk-a', symbol: 'BRK.A', raw_symbol: 'BRK.A' }), found({ symbol: 'BRK.B', raw_symbol: 'BRK.B', description: 'Berkshire Hathaway Inc. Class B', exchange: undefined }),
    ]);
    expect((await preview({ ...LIMIT, symbol: 'BRK-B' })).instrument).toEqual({ symbol: 'BRK-B', name: 'Berkshire Hathaway Inc. Class B', exchange: null, currency: 'USD' });
    expect(requests()[0]).toEqual([SEARCH, { substring: 'BRK.B' }]);
  });

  const NONE = 'SnapTrade found no US stock or fund AAPL in US dollars for this account.';
  it.each([
    ['only the listing in Mexico', [found({ symbol: 'AAPL.MX' })], NONE], ['only a price in another currency', [found({ currency: { code: 'CAD' } })], NONE],
    ['only another kind', [found({ type: { code: 'wt' } })], NONE], ['no kind', [found({ type: undefined })], NONE], ['no ID', [found({ id: undefined })], NONE],
    ['two that fit', [found(), found({ id: OTHER_ID })], 'SnapTrade found more than one AAPL, so this order cannot be sent.'],
  ])('refuses when the search has %s', async (_name, rows, message) => {
    answers[SEARCH] = json(rows);
    answers[ANY_SEARCH] = json([]);
    expect(await failure(preview())).toEqual(withCode('NOT_TRADABLE', message));
    answers[SEARCH] = json([]);
    answers[ANY_SEARCH] = json(rows); // under the same rules
    expect(await failure(preview())).toEqual(withCode('NOT_TRADABLE', message));
  });

  it('refuses a listing in London, also when it is priced in US dollars', async () => {
    const fund = { symbol: 'VUSD.L', raw_symbol: 'VUSD', description: 'Vanguard S&P 500 UCITS ETF', type: { code: 'et' }, exchange: { name: 'London Stock Exchange', suffix: '.L' } };
    for (const address of [SEARCH, ANY_SEARCH]) answers[address] = json([found(fund)]);
    expect(await failure(preview({ ...LIMIT, symbol: 'VUSD-L' }))).toEqual(withCode('NOT_TRADABLE', NONE.replace('AAPL', 'VUSD-L')));
  });

  it.each([['is empty', []], ['has nothing that fits', [found({ id: 'mx', symbol: 'AAPL.MX' }), found({ id: 'cad', currency: { code: 'CAD' } })]]])('asks the general search once when the one of the account %s', async (_name, rows) => {
    answers[SEARCH] = json(rows);
    answers[ANY_SEARCH] = json([found()]);
    expect((await preview()).ref).toEqual({ universalSymbolId: STOCK_ID });
    expect(requests().slice(0, 2)).toEqual([[SEARCH, { substring: 'AAPL' }], [ANY_SEARCH, { substring: 'AAPL' }]]);
    expect(requests().slice(2).map(([address]) => address)).toEqual([QUOTES, IMPACT]);
    answers[ANY_SEARCH] = json([]);
    expect(await failure(preview())).toEqual(withCode('NOT_TRADABLE', NONE));
    answers[SEARCH] = json({ results: [found()] });
    expect(await failure(preview())).toEqual(withCode('UNREACHABLE'));
  });

  it('does not ask it when the one of the account finds two that fit', async () => {
    answers[SEARCH] = json([found(), found({ id: OTHER_ID })]);
    expect((await failure(preview())).code).toBe('NOT_TRADABLE');
    expect(requests()).toEqual([[SEARCH, { substring: 'AAPL' }]]);
  });

  it.each([
    ['another stock', [quote({ symbol: { id: OTHER_ID, symbol: 'AAPL' } })]], ['no stock', [quote({ symbol: null })]],
    ['no price', [quote({ last_trade_price: null })]], ['nothing', []],
  ])('has no price when the quote has %s', async (_name, quotes) => {
    answers[QUOTES] = json(quotes);
    expect((await preview()).price).toBeNull();
  });

  it('fails when the price cannot be read', async () => {
    answers[QUOTES] = json({ detail: 'x' }, 503);
    expect(await failure(preview())).toEqual(withCode('UNREACHABLE', AWAY));
  });

  describe('when the broker checks the order', () => {
    it.each([400, 403])('passes on its no (%i)', async (status) => {
      answers[IMPACT] = json({ detail: 'Insufficient buying power.', code: 1 }, status);
      expect(await failure(preview())).toEqual(withCode('REFUSED', 'Insufficient buying power.'));
    });

    it.each([
      ['no answer in time', timeout], ['a 402', json({ detail: 'x' }, 402)], ['a 404', json({ error: 'x' }, 404)], ['a 429', json({}, 429)], ['a 500', json({}, 500)],
      ['a 501', json({ error: 'x' }, 501)], ['a 200 that is not JSON', () => new Response('<html>')], ['a 200 with something else', json({ detail: 'x' })],
    ])('goes on without a fee after %s', async (_name, answer) => {
      answers[IMPACT] = answer;
      expect(await preview()).toMatchObject({ price: 150.31, fees: null, warnings: [DELAYED, NOT_CHECKED], ref: { universalSymbolId: STOCK_ID } });
      expect(asked(IMPACT)).toBe(1);
    });

    it.each([
      ['another stock', { symbol: { universal_symbol_id: OTHER_ID } }], ['another currency', { symbol: { universal_symbol_id: STOCK_ID, currency: { id: 'c-1', code: 'CAD' } } }],
      ['another side', { action: 'SELL' }], ['another number of shares', { units: 20 }], ['another limit', { price: 1502.5 }], ['another account', { account: 'acc-9' }],
      ['another type', { order_type: 'Market', price: null }],
    ])('refuses when it answers about %s', async (_name, trade) => {
      answers[IMPACT] = json(impact({ trade }));
      expect(await failure(preview())).toEqual(withCode('REFUSED', 'SnapTrade answered about another order than yours, so this order cannot be sent.'));
    });

    it('adds the cost of changing money to the fee', async () => {
      answers[IMPACT] = json(impact({ estimated_commission: 1.5, forex_fees: 0.25 }));
      expect((await preview()).fees).toBe(1.75);
    });

    it.each([
      ['the fee is null', { estimated_commission: null, remaining_cash: null }], ['the amounts are in another currency', { currency: 'c-1' }],
    ])('does not make up a fee or an amount when %s', async (_name, change) => {
      answers[IMPACT] = json(impact(change));
      expect(await preview()).toMatchObject({ fees: null, warnings: [DELAYED] });
    });

    it('refuses to buy with borrowed money, but not to sell', async () => {
      answers[IMPACT] = json(impact({ remaining_cash: -50.5 }));
      expect(await failure(preview())).toEqual(withCode(
        'REFUSED', 'This order costs more than the cash in this account, which would be at -$50.50 after it. This site sends no orders with borrowed money.',
      ));
      answers[POSITIONS] = json({ results: [position()] });
      answers[IMPACT] = json(impact({ remaining_cash: -50.5, trade: { action: 'SELL' } }));
      expect((await preview({ ...LIMIT, side: 'sell' })).warnings).toEqual([DELAYED, 'After this order, this account would have about -$50.50 in cash.']);
    });

    it('wants 2% of a market purchase to be left, and nothing after a limit order', async () => {
      const leaves = (remaining_cash, order_type = 'Market') => { answers[IMPACT] = json(impact({ remaining_cash, trade: { order_type, price: null } })); };
      leaves(6.02); // 2 at $150.31 are $300.62, and 2% of that is $6.0124
      expect(await preview(MARKET)).toMatchObject({ price: 150.31, fees: 0 });
      leaves(6.01);
      expect(await failure(preview(MARKET))).toEqual(withCode('REFUSED',
        'This order may cost more than the cash in this account, which would be at $6.01 after it. A market order can cost more than the last price, so this site counts 2% more for it. This site sends no orders with borrowed money.'));
      leaves(0, 'Limit');
      expect(await preview()).toMatchObject({ price: 150.31 });
    });
  });

  describe('of a sale', () => {
    const sell = (quantity, change) => preview({ ...LIMIT, side: 'sell', quantity, ...change });
    const TOO_MANY = 'This order sells more AAPL than this account holds. This site sells no borrowed shares.';
    const hold = (...results) => { answers[POSITIONS] = json({ results }); };
    beforeEach(() => { answers[IMPACT] = json(impact({ trade: { action: 'SELL', units: undefined } })); });

    it('takes what the account holds, and refuses more before the broker checks it', async () => {
      hold(position({ units: '10' }));
      expect((await sell(10)).ref).toEqual({ universalSymbolId: STOCK_ID });
      expect(await failure(sell(11))).toEqual(withCode('REFUSED', TOO_MANY));
      expect(await failure(sell(100, { type: 'market', limitPrice: null }))).toEqual(withCode('REFUSED', TOO_MANY));
      expect([asked(POSITIONS), asked(IMPACT)]).toEqual([1, 1]);
    });

    it.each([
      ['a depositary receipt', 'AAPL', [position({ kind: 'adr', units: '2' })]],
      ['a share class', 'BRK-B', [position({ instrument: named('BRK.B', 'stock'), units: '2' })]],
      ['two lots together', 'AAPL', [position({ units: '1' }), position({ units: '1' })]],
    ])('counts %s', async (_name, symbol, results) => {
      hold(...results);
      const theirs = symbol.replace('-', '.');
      answers[SEARCH] = json([found({ symbol: theirs, raw_symbol: theirs })]);
      expect((await sell(2, { symbol })).ref).toEqual({ universalSymbolId: STOCK_ID });
      expect(await failure(sell(3, { symbol }))).toEqual(withCode('REFUSED', TOO_MANY.replace('AAPL', symbol)));
    });

    it.each([
      ['holds nothing', []], ['holds another stock', [position({ instrument: named('AAPLX', 'stock') })]], ['holds the listing in Mexico', [position({ instrument: named('AAPL.MX', 'stock') })]],
      ['has another kind under the same ticker', [position({ kind: 'cfd' })]], ['is short already', [position({ units: '-3' })]],
    ])('refuses when the account %s', async (_name, results) => {
      hold(...results);
      expect(await failure(sell(1))).toEqual(withCode('REFUSED', TOO_MANY));
    });

    it('refuses when nobody knows what the account holds', async () => {
      hold(position(), position({ units: null }));
      expect(await failure(sell(1))).toEqual(withCode('REFUSED', 'The broker did not say how much AAPL this account holds, so this order cannot be sent.'));
    });

    it.each([
      ['are not there in time', timeout, 'UNREACHABLE'], ['are a 503', json({}, 503), 'UNREACHABLE'], ['are a 429', json({}, 429), 'RATE_LIMITED'], ['have another shape', json([position()]), 'UNREACHABLE'],
    ])('refuses when the holdings %s', async (_name, answer, code) => {
      answers[POSITIONS] = answer;
      expect(await failure(sell(1))).toEqual(withCode(code));
      expect(asked(IMPACT)).toBe(0);
    });

    it('does not need cash', async () => {
      hold(position());
      answers[IMPACT] = json({}, 503);
      answers[BALANCES] = json({ ...BALANCE, cash: [{ currency: 'USD', amount: '-50' }] });
      expect((await sell(10)).warnings).toEqual([DELAYED, NOT_CHECKED]);
    });
  });

  describe('of a purchase when the broker does not say how much cash would be left', () => {
    const NOT_ENOUGH = (cash) => `This order costs more than this account has in cash, which is ${cash}. This site sends no orders with borrowed money.`;
    const MAY_COST_MORE = (cash) => `This order may cost more than this account has in cash, which is ${cash}. A market order can cost more than the last price, so this site counts 2% more for it. This site sends no orders with borrowed money.`;
    const NOT_SAID = 'The broker did not say how much cash this account has, so this order cannot be sent.';
    const have = (cash) => { answers[BALANCES] = json({ ...BALANCE, cash }); };
    const SILENT = [
      ['no check', json({}, 503)], ['no amount', json(impact({ remaining_cash: null, trade: { units: undefined, order_type: undefined } }))],
      ['an amount in another currency', json(impact({ currency: 'c-1', trade: { units: undefined, order_type: undefined } }))],
    ];

    it.each(SILENT)('refuses what costs more than the cash in US dollars, with %s', async (_name, answer) => {
      answers[IMPACT] = answer;
      expect(await failure(preview({ ...LIMIT, quantity: 10 }))).toEqual(withCode('REFUSED', NOT_ENOUGH('$1,500.25'))); // 10 at $150.25
      ctx = newClient();
      have([{ currency: 'CAD', amount: '9000' }, { currency: 'USD', amount: '300.49' }]);
      expect(await failure(preview())).toEqual(withCode('REFUSED', NOT_ENOUGH('$300.49'))); // 2 at $150.25
      ctx = newClient();
      have([{ currency: 'USD', amount: '300.50' }]);
      expect((await preview()).ref).toEqual({ universalSymbolId: STOCK_ID });
      expect(await failure(preview(MARKET))).toEqual(withCode('REFUSED', MAY_COST_MORE('$300.50'))); // 2 at $150.31, and 2% of that
    });

    it.each([[[]], [null], [[{ currency: 'CAD', amount: '9000' }]], [[{ currency: 'USD', amount: null }]]])('refuses when the cash is not known either (%j)', async (cash) => {
      answers[IMPACT] = json({}, 503);
      have(cash);
      expect(await failure(preview())).toEqual(withCode('REFUSED', NOT_SAID));
    });

    it('refuses when the cash cannot be read', async () => {
      answers[IMPACT] = json({}, 503);
      answers[BALANCES] = timeout;
      expect(await failure(preview())).toEqual(withCode('UNREACHABLE', AWAY));
    });
  });
});

describe('preview from what SnapTrade read earlier', () => {
  const SALE = { ...LIMIT, side: 'sell' };
  const OLD = 'SnapTrade last read this account at 8:59 AM New York time. Newer trades are not counted.'; // it is 10 AM there
  const readAt = (time) => {
    answers[BALANCES] = json({ ...BALANCE, data_freshness: { as_of: time } });
    answers[POSITIONS] = json({ results: [position()], data_freshness: { as_of: time } });
  };
  const warnings = async (typed) => (await snaptrade.preview(ctx, ACCOUNT_ID, typed)).warnings;
  beforeEach(() => { answers[IMPACT] = json({}, 503); });

  it.each([['a sale', SALE], ['a purchase', LIMIT]])('says so when that is over an hour ago, for %s', async (_name, typed) => {
    readAt('2026-12-28T13:59:59.999Z');
    expect(await warnings(typed)).toEqual([DELAYED, OLD, NOT_CHECKED]);
  });

  it('names the day when that is another one', async () => {
    readAt('2026-12-24T19:05:00.000Z');
    expect(await warnings(SALE)).toEqual([DELAYED, 'SnapTrade last read this account at 2:05 PM New York time on Dec 24, 2026. Newer trades are not counted.', NOT_CHECKED]);
  });

  it.each(['2026-12-28T14:00:00.000Z', '2026-12-28T15:00:00.000Z', null, 'soon'])('says nothing after %j', async (time) => {
    readAt(time);
    for (const typed of [SALE, LIMIT]) expect(await warnings(typed)).toEqual([DELAYED, NOT_CHECKED]);
  });

  it('says nothing about a cash that was not used, because the broker checked the order', async () => {
    readAt('2026-12-24T19:05:00.000Z');
    answers[IMPACT] = json(impact());
    await snaptrade.listAccounts(ctx);
    expect(await warnings(LIMIT)).toEqual([DELAYED, 'After this order, this account would have about $1,199.75 in cash.']);
  });
});

describe('checkFunds', () => {
  const check = (change, price = 150.31, fees = 0) => snaptrade.checkFunds(ctx, ACCOUNT_ID, { ...LIMIT, ...change }, { ...PREVIEW, price, fees });
  const RECENT = [ORDERS, { only_executed: 'false' }];

  it('lets the broker check a purchase once more', async () => {
    await check();
    expect(requests()).toEqual([
      RECENT,
      [IMPACT, { account_id: ACCOUNT_ID, action: 'BUY', universal_symbol_id: STOCK_ID, order_type: 'Limit', time_in_force: 'Day', price: 150.25, units: 2 }],
    ]);
    answers[IMPACT] = json(impact({ remaining_cash: -0.5 }));
    expect(await failure(check())).toEqual(withCode(
      'REFUSED', 'This order costs more than the cash in this account, which would be at -$0.50 after it. This site sends no orders with borrowed money.',
    ));
  });

  it('compares with the cash of this moment when the broker does not say how much would be left', async () => {
    const have = (amount) => { answers[BALANCES] = json({ ...BALANCE, cash: [{ currency: 'USD', amount }] }); };
    answers[IMPACT] = json({}, 503);
    await snaptrade.listAccounts(ctx); // $1,500.25, which is kept for a minute
    have('306.62');
    await check();
    await check(MARKET, 150.3); // $300.60, and 2% of that
    expect(await failure(check(MARKET, 150.31))).toEqual(withCode('REFUSED',
      'This order may cost more than this account has in cash, which is $306.62. A market order can cost more than the last price, so this site counts 2% more for it. This site sends no orders with borrowed money.'));
  });

  it('compares a sale with what the account holds at this moment, and asks for nothing but that and the orders before it', async () => {
    answers[POSITIONS] = json({ results: [position({ units: '2' })] });
    await snaptrade.listPositions(ctx, ACCOUNT_ID); // kept for a minute
    await check({ side: 'sell' });
    answers[POSITIONS] = json({ results: [] });
    expect(await failure(check({ side: 'sell' }))).toEqual(withCode('REFUSED', 'This order sells more AAPL than this account holds. This site sells no borrowed shares.'));
    expect(requests()).toEqual([[POSITIONS], RECENT, [POSITIONS], RECENT, [POSITIONS]]);
  });

  it('gives no price, because that of a holding can be hours old', async () => {
    answers[POSITIONS] = json({ results: [position()] });
    expect(await check({ side: 'sell' })).toBeUndefined();
  });

  const leg = (action, change) => ({ leg_id: null, instrument: { kind: 'stock', id: 'i-1', symbol: 'AAPL', raw_symbol: 'AAPL' }, action, ...change });
  const waiting = (...orders) => { answers[ORDERS] = json({ results: orders }); };
  // It is 15:00. What was filled at 14:30 is in the figures of this moment, and not in those of the morning.
  const [NOW, MORNING, FILLED] = ['2026-12-28T15:00:00.000Z', '2026-12-28T11:00:00.000Z', '2026-12-28T14:30:00.000Z'];
  const FINAL = ['EXECUTED', 'CANCELED', 'REJECTED', 'FAILED', 'EXPIRED', 'REPLACED'];
  const NOT_FINAL = [
    'NONE', 'PENDING', 'ACCEPTED', 'QUEUED', 'TRIGGERED', 'ACTIVATED', 'PENDING_RISK_REVIEW', 'CONTINGENT_ORDER', 'PARTIAL', 'PARTIALLY_EXECUTED', 'AWAITING_USER_APPROVAL',
    'CANCEL_PENDING', 'REPLACE_PENDING', 'STOPPED', 'SUSPENDED', 'PARTIAL_CANCELED', 'SOMETHING_NEW', undefined,
  ];

  describe('of a sale next to other orders', () => {
    const AFTER_SALES = 'This order sells more AAPL than this account holds after the sales that are still open or not counted yet. This site sells no borrowed shares.';
    const TOO_MANY = 'This order sells more AAPL than this account holds. This site sells no borrowed shares.';
    const NOT_SAID = 'The broker did not say how much AAPL this account holds, so this order cannot be sent.';
    const sale = (change) => order({ total_quantity: '10', filled_quantity: '0', time_executed: FILLED, legs: [leg('SELL')], ...change });
    const sell = (quantity) => check({ side: 'sell', quantity });
    const holdTen = (as_of) => { answers[POSITIONS] = json({ results: [position({ units: '10' })], data_freshness: { as_of } }); };
    beforeEach(() => holdTen(NOW));

    it.each([
      ['none', [], 10], ['a waiting sale of ten', [sale()], 0], ['one of which four are filled', [sale({ filled_quantity: '4' })], 4],
      ['two', [sale({ total_quantity: '3' }), sale({ total_quantity: '2', order_type: { kind: 'market' } })], 5], ['a short sale', [sale({ legs: [leg('SELL_SHORT')] })], 0],
      ['one of which six were cancelled', [sale({ status: 'PARTIAL_CANCELED', canceled_quantity: '6', filled_quantity: '4' })], 10],
      ['one of another stock', [sale({ legs: [leg('SELL', { instrument: { kind: 'stock', symbol: 'AAPLX' } })] })], 10],
      ['one of an option', [sale({ legs: [leg('SELL_TO_OPEN', { instrument: { kind: 'option', symbol: 'AAPL  270115C00200000' } })] })], 10],
      ['a purchase', [sale({ legs: [leg('BUY')] })], 10],
      ['one that does not say of what', [sale({ total_quantity: '3', legs: [leg('SELL', { instrument: null })] })], 7], ['one that says nothing at all', [sale({ total_quantity: '3', legs: [] })], 7],
    ])('sells what is left beside %s', async (_name, orders, left) => {
      waiting(...orders);
      if (left) await sell(left);
      expect(await failure(sell(left + 1))).toEqual(withCode('REFUSED', left === 10 ? TOO_MANY : AFTER_SALES));
    });

    it('knows a share class in the spelling of the broker', async () => {
      const instrument = named('BRK.B', 'stock');
      answers[POSITIONS] = json({ results: [position({ instrument, units: '10' })] });
      waiting(sale({ legs: [leg('SELL', { instrument })] }));
      expect(await failure(check({ side: 'sell', symbol: 'BRK-B', quantity: 1 }))).toEqual(withCode('REFUSED', AFTER_SALES.replace('AAPL', 'BRK-B')));
    });

    it.each([...FINAL.map((status) => [status, 10]), ...NOT_FINAL.map((status) => [status, 0])])('that is %s leaves %i of ten', async (status, left) => {
      waiting(sale({ status }));
      if (left) await sell(left);
      else expect(await failure(sell(1))).toEqual(withCode('REFUSED', AFTER_SALES));
    });

    it.each([
      ['how many shares it is for', { total_quantity: null }], ['that it is for any', { total_quantity: '0' }], ['a number of shares that can be', { total_quantity: '-10' }],
      ['how many of nothing were filled', { status: 'EXECUTED', total_quantity: '0', filled_quantity: null, time_executed: NOW.replace('15:00', '15:01') }], ['which of its parts is how large', { legs: [leg('SELL'), leg('BUY_TO_CLOSE', { instrument: { kind: 'option', symbol: 'AAPL  270115C00200000' } })] }],
    ])('sells nothing beside one that does not say %s', async (_name, change) => {
      waiting(sale(change));
      expect(await failure(sell(1))).toEqual(withCode('REFUSED', NOT_SAID));
    });

    const filled = (change) => sale({ status: 'EXECUTED', filled_quantity: '10', open_quantity: '0', ...change });
    it.each([
      ['was filled', {}, 0], ['is partly filled', { status: 'PARTIALLY_EXECUTED', filled_quantity: '4' }, 0],
      ['was partly filled before the rest was cancelled', { status: 'PARTIAL_CANCELED', filled_quantity: '4', canceled_quantity: '6' }, 6],
      ['was partly filled before it expired', { status: 'EXPIRED', filled_quantity: '4' }, 6], ['was filled, without saying how much', { filled_quantity: null }, 0],
      ['was filled earlier', { time_executed: '2026-12-28T10:59:59.999Z' }, 10], ['was filled earlier and changed since', { time_executed: '2026-12-28T10:59:00Z', time_updated: FILLED }, 10],
      ['was filled at that very moment', { time_executed: MORNING }, 10],
      ['says only when it last changed', { time_executed: null, time_updated: FILLED }, 0], ['last changed earlier', { time_executed: null, time_updated: '2026-12-28T10:59:00Z' }, 10],
      ['says only that it was placed earlier, which is not when it was filled', { time_executed: null, time_placed: '2026-12-28T10:59:00Z' }, 0],
      ['has no time at all', { time_executed: null, time_placed: null }, 0],
      ['was of another stock', { legs: [leg('SELL', { instrument: named('SPY', 'etf') })] }, 10], ['was a purchase', { legs: [leg('BUY')] }, 10],
    ])('counts what was filled after the holdings were read: a sale that %s', async (_name, change, left) => {
      holdTen(MORNING);
      waiting(filled(change));
      if (left) await sell(left);
      expect(await failure(sell(left + 1))).toEqual(withCode('REFUSED', left === 10 ? TOO_MANY : AFTER_SALES));
    });

    it.each([undefined, null, 'soon'])('sells nothing beside a filled sale when the holdings were read at %j', async (as_of) => {
      holdTen(as_of);
      waiting(filled({ total_quantity: '1', filled_quantity: '1' }));
      expect(await failure(sell(1))).toEqual(withCode('REFUSED', NOT_SAID));
      waiting(filled({ legs: [leg('SELL', { instrument: named('SPY', 'etf') })] }), sale({ status: 'CANCELED' }));
      await sell(10);
    });

    it('sells nothing beside a filled order of several parts, which does not say how many shares it took', async () => {
      const parts = [leg('SELL'), leg('BUY_TO_CLOSE', { instrument: { kind: 'option', symbol: 'AAPL  270115C00200000' } })];
      waiting(filled({ total_quantity: '1', filled_quantity: '1', legs: parts }));
      await sell(10);
      holdTen(MORNING);
      expect(await failure(sell(1))).toEqual(withCode('REFUSED', NOT_SAID));
      waiting(filled({ status: 'CANCELED', filled_quantity: '0', legs: parts }));
      await sell(10);
    });
  });

  describe('of a purchase next to other orders', () => {
    const purchase = (change) => order({ order_type: { kind: 'limit', limit_price: '100' }, filled_quantity: '0', execution_price: '99', time_executed: FILLED, legs: [leg('BUY')], ...change });
    const BORROWED = 'This site sends no orders with borrowed money.';
    const NOT_KNOWN = 'Another purchase is still open at Webull, and its cost is not known yet. Nothing was sent. Please review the order again when it has filled.';
    const leaves = (remaining_cash) => { answers[IMPACT] = json(impact({ remaining_cash })); };
    const have = (amount, as_of = NOW) => { answers[BALANCES] = json({ ...BALANCE, cash: [{ currency: 'USD', amount }], data_freshness: { as_of } }); };
    const LEFT = (amount) => `This order costs more than this account has in cash, which is ${amount} after the purchases that are still open or not counted yet. ${BORROWED}`;

    const BESIDE = [
      ['a purchase of ten at $100', 1000, [purchase()]], ['one of which four are filled', 600, [purchase({ filled_quantity: '4', status: 'PARTIALLY_EXECUTED' })]],
      ['one of another stock', 50, [purchase({ total_quantity: '1', order_type: { kind: 'stop_limit', limit_price: '50' }, legs: [leg('BUY', { instrument: named('SPY', 'etf') })] })]],
      ['two', 1200, [purchase(), purchase({ total_quantity: '2' })]],
    ];
    it.each(BESIDE)('takes the cost of %s from the cash that the broker says is left', async (_name, cost, orders) => {
      waiting(...orders);
      leaves(cost);
      await check();
      leaves(cost - 0.5);
      expect(await failure(check())).toEqual(withCode('REFUSED',
        `This order costs more than the cash in this account, which would be at -$0.50 after it and the purchases that are still open. ${BORROWED}`));
      expect(asked(BALANCES)).toBe(0);
    });

    it.each(BESIDE)('takes the cost of %s from the cash in the account when the broker does not say what is left', async (_name, cost, orders) => {
      waiting(...orders);
      leaves(null);
      have(String(300.5 + cost)); // this order is 2 at $150.25
      await check();
      have(String(300.49 + cost));
      expect(await failure(check())).toEqual(withCode('REFUSED', LEFT('$300.49')));
    });

    const filled = (change) => purchase({ status: 'EXECUTED', filled_quantity: '10', open_quantity: '0', ...change });
    it.each([
      ['was filled at $99', 990, [filled()]], ['is partly filled', 996, [filled({ status: 'PARTIALLY_EXECUTED', filled_quantity: '4' })]], // 4 at $99 and 6 at $100
      ['was a market order, of which the rest was cancelled', 396, [filled({ status: 'PARTIAL_CANCELED', order_type: { kind: 'market' }, filled_quantity: '4', canceled_quantity: '6' })]],
      ['says only when it last changed', 990, [filled({ time_executed: null, time_updated: FILLED })]], ['has no time at all', 990, [filled({ time_executed: null, time_placed: null })]],
      ['was filled, beside one that is waiting', 1990, [filled(), purchase()]],
    ])('takes off what was paid after the cash was read: a purchase that %s', async (_name, cost, orders) => {
      waiting(...orders);
      leaves(null);
      have(String(300.5 + cost), MORNING);
      await check();
      have(String(300.49 + cost), MORNING);
      expect(await failure(check())).toEqual(withCode('REFUSED', LEFT('$300.49')));
    });

    it('buys nothing with the $1,000 of the morning that is spent', async () => {
      waiting(filled({ execution_price: '100' }));
      leaves(null);
      have('1000', MORNING);
      expect(await failure(check())).toEqual(withCode('REFUSED', LEFT('$0.00')));
    });

    it.each([
      ['a purchase before the cash was read', filled({ time_executed: '2026-12-28T10:59:59.999Z', execution_price: null })], ['a filled sale', filled({ legs: [leg('SELL')] })],
      ['one of which nothing was filled', filled({ status: 'CANCELED', filled_quantity: null, execution_price: null })],
    ])('takes nothing off for %s', async (_name, one) => {
      waiting(one);
      leaves(null);
      have('300.5', MORNING);
      await check();
    });

    it.each([
      ['at no known price', { execution_price: null }, MORNING], ['of an option', { legs: [leg('BUY_TO_OPEN', { instrument: { kind: 'option', symbol: 'AAPL  270115C00200000' } })] }, MORNING],
      ['of several parts', { legs: [leg('SELL_TO_OPEN'), leg('BUY_TO_OPEN')] }, MORNING], ['when nobody knows from when the cash is', {}, null],
    ])('buys nothing beside a filled purchase %s', async (_name, change, as_of) => {
      waiting(filled(change));
      leaves(null);
      have('100000', as_of);
      expect(await failure(check())).toEqual(withCode('REFUSED', 'The broker did not say how much cash this account has, so this order cannot be sent.'));
    });

    it('takes the purchases that wait and 2% of a market order from what the broker says is left', async () => {
      const answer = (remaining_cash) => { answers[IMPACT] = json(impact({ remaining_cash, trade: { order_type: 'Market', price: null } })); };
      waiting(purchase());
      answer(1006.02);
      await check(MARKET);
      answer(1006.01);
      expect(await failure(check(MARKET))).toEqual(withCode('REFUSED',
        `This order may cost more than the cash in this account, which would be at $6.01 after it and the purchases that are still open. A market order can cost more than the last price, so this site counts 2% more for it. ${BORROWED}`));
    });

    it.each([
      ['a sale', purchase({ legs: [leg('SELL')] })], ['a filled one', purchase({ status: 'EXECUTED', order_type: { kind: 'market' }, filled_quantity: '10' })],
      ['a market order of which the rest was cancelled', purchase({ status: 'PARTIAL_CANCELED', order_type: { kind: 'market' }, filled_quantity: '4', canceled_quantity: '6' })],
    ])('has nothing against %s', async (_name, one) => {
      waiting(one);
      leaves(0);
      await check();
    });

    it('finds no extra cash or shares in an order that says more was filled and cancelled than it was for', async () => {
      const odd = { status: 'PARTIAL_CANCELED', filled_quantity: '4', canceled_quantity: '10' };
      waiting(purchase(odd), purchase({ ...odd, legs: [leg('SELL')] }));
      leaves(-0.5);
      expect((await failure(check())).code).toBe('REFUSED');
      answers[POSITIONS] = json({ results: [position({ units: '1' })] });
      expect((await failure(check({ side: 'sell' }))).code).toBe('REFUSED');
    });

    it.each([
      ['a market order', { order_type: { kind: 'market' } }], ['a stop order', { order_type: { kind: 'stop', stop_price: '105' } }], ['no type', { order_type: null }],
      ['a limit of 0', { order_type: { kind: 'market', limit_price: '0' } }], ['no number of shares', { total_quantity: null }], ['no shares', { total_quantity: '0' }], ['less than none', { total_quantity: '-10' }],
      ['nothing about what it is', { legs: [] }],
      ['an option, which costs a hundred times its price', { legs: [leg('BUY_TO_OPEN', { instrument: { kind: 'option', symbol: 'AAPL  270115C00200000' } })] }],
      ['an order of several parts', { legs: [leg('SELL_TO_OPEN'), leg('BUY_TO_OPEN')] }],
    ])('buys nothing beside a purchase whose cost is not known: %s', async (_name, change) => {
      waiting(purchase(change));
      expect(await failure(check())).toEqual(withCode('REFUSED', NOT_KNOWN));
      expect(asked(IMPACT)).toBe(0);
    });

    it('says "your broker" when SnapTrade has no name for it', async () => {
      waiting(purchase({ order_type: { kind: 'market' } }));
      answers[CONNECTIONS] = json([connection({ brokerage: { display_name: null } })]);
      expect(await failure(check())).toEqual(withCode('REFUSED', NOT_KNOWN.replace('Webull', 'your broker')));
      answers[CONNECTIONS] = json({ detail: 'busy' }, 503); // which must not take the place of the reason
      expect(await failure(check())).toEqual(withCode('REFUSED', NOT_KNOWN.replace('Webull', 'your broker')));
    });

    it.each([
      ['the broker gives now', 1, 0], ['was in the preview, when the broker gives none now', null, 1],
    ])('adds the fee that %s when it does not say what cash is left', async (_name, estimated_commission, inPreview) => {
      answers[IMPACT] = json(impact({ remaining_cash: null, estimated_commission }));
      have('301.5');
      await check({}, 150.31, inPreview);
      have('301.49');
      expect(await failure(check({}, 150.31, inPreview))).toEqual(withCode('REFUSED', `This order with its fee costs more than this account has in cash, which is $301.49. ${BORROWED}`));
    });

    it('needs no fee that nobody knows', async () => {
      answers[IMPACT] = json({}, 503);
      have('300.5');
      await check({}, 150.31, null);
    });
  });

  const NO_LIST = "SnapTrade cannot read the open orders of this account, so this order cannot be sent from here. Nothing was sent. Please use your broker's app.";
  it.each([
    ['is not there in time', timeout, 'UNREACHABLE'], ['is a 503', json({}, 503), 'UNREACHABLE'], ['is a 429', json({}, 429), 'RATE_LIMITED'],
    ['is not offered by the brokerage', json({ error: 'not yet implemented' }, 501), 'REFUSED', NO_LIST], ['is not allowed for the key', json({ detail: 'Feature is not enabled' }, 403), 'REFUSED', NO_LIST],
    ['has another shape', json([]), 'UNREACHABLE'],
  ])('lets nothing go out when the list of orders %s', async (_name, answer, code, message) => {
    answers[POSITIONS] = json({ results: [position()] });
    answers[ORDERS] = answer;
    for (const side of ['buy', 'sell']) {
      const error = await failure(check({ side }));
      expect(error).toEqual(withCode(code, message));
      if (message) expect(error.cause.code).toMatch(/^HTTP (501|403), code none$/); // for the log
    }
    expect(requests()).toEqual([RECENT, RECENT]);
  });
});

// SnapTrade allows a personal key ten requests a minute that count for one account.
describe('a preview and its confirm', () => {
  const COUNTED = [BALANCES, POSITIONS, ORDERS, QUOTES];
  const NAMING = [...COUNTED, SEARCH, IMPACT, PLACE]; // if those that name the account in another way should count too
  const count = (addresses) => addresses.reduce((sum, address) => sum + asked(address), 0);

  it.each([
    ['a limit sale', { ...LIMIT, side: 'sell' }, 6, 9], ['a market sale', { ...MARKET, side: 'sell' }, 7, 10],
    ['a limit purchase', LIMIT, 5, 9], ['a market purchase', MARKET, 6, 10],
  ])('ask at most ten times for %s, when the broker checks nothing and nothing is kept', async (_name, typed, counted, naming) => {
    answers[POSITIONS] = json({ results: [position()] });
    answers[IMPACT] = json({}, 503);
    answers[ORDERS] = json({ results: [order({ status: 'EXECUTED' })] });
    await snaptrade.listAccounts(ctx);
    const previewed = await snaptrade.preview(ctx, ACCOUNT_ID, typed);
    vi.setSystemTime(Date.now() + 60_000);
    await snaptrade.listAccounts(ctx);
    if (typed.type === 'market') await snaptrade.latestPrice(ctx, ACCOUNT_ID, previewed);
    await snaptrade.checkFunds(ctx, ACCOUNT_ID, typed, previewed);
    await snaptrade.place(ctx, ACCOUNT_ID, typed, previewed, ORDER_ID);
    expect([count(COUNTED), count(NAMING)]).toEqual([counted, naming]);
  });
});

describe('latestPrice', () => {
  it('asks for the price of the very instrument in the preview', async () => {
    expect(await snaptrade.latestPrice(ctx, ACCOUNT_ID, PREVIEW)).toBe(150.31);
    expect(requests()).toEqual([[QUOTES, { symbols: STOCK_ID }]]);
    answers[QUOTES] = json([quote({ symbol: { id: OTHER_ID } })]);
    expect(await snaptrade.latestPrice(ctx, ACCOUNT_ID, PREVIEW)).toBeNull();
  });
});

describe('place', () => {
  const place = (order = LIMIT) => snaptrade.place(ctx, ACCOUNT_ID, order, PREVIEW, ORDER_ID);

  it('sends the instrument of the preview, for the day, under the ID of this site', async () => {
    expect(await place()).toEqual({ status: 'sent', brokerOrderId: 'b-order-1', url: null, message: null });
    expect(requests()).toEqual([[PLACE, {
      account_id: ACCOUNT_ID, action: 'BUY', universal_symbol_id: STOCK_ID, order_type: 'Limit', time_in_force: 'Day', trading_session: 'REGULAR', price: 150.25, units: 2,
      client_order_id: ORDER_ID,
    }]]);
  });

  it('sends a market order without a price', async () => {
    answers[PLACE] = json(placed({ action: 'SELL', order_type: 'Market', limit_price: '149.00' })); // some brokers add a limit of their own
    expect(await place({ ...MARKET, side: 'sell' })).toMatchObject({ status: 'sent', message: null });
    expect(requests()).toEqual([[PLACE, {
      account_id: ACCOUNT_ID, action: 'SELL', universal_symbol_id: STOCK_ID, order_type: 'Market', time_in_force: 'Day', trading_session: 'REGULAR', units: 2,
      client_order_id: ORDER_ID,
    }]]);
  });

  it.each([
    ['NONE', 'PENDING', 'ACCEPTED', 'QUEUED', 'TRIGGERED', 'ACTIVATED', 'PENDING_RISK_REVIEW', 'CONTINGENT_ORDER', 'PARTIAL', 'PARTIALLY_EXECUTED', 'EXECUTED', 'CANCEL_PENDING',
      'REPLACE_PENDING', 'CANCELED', 'PARTIAL_CANCELED', 'EXPIRED', 'REPLACED', 'STOPPED', 'SUSPENDED', 'SOMETHING_NEW'].map((status) => [status, 'sent']),
    [['AWAITING_USER_APPROVAL', 'waiting']],
  ].flat())('calls an answer of %s %s', async (status, ours) => {
    answers[PLACE] = json(placed({ status }));
    expect(await place()).toEqual({ status: ours, brokerOrderId: 'b-order-1', url: null, message: null });
  });

  it.each(['REJECTED', 'FAILED'])('is refused when a success says %s', async (status) => {
    answers[PLACE] = json(placed({ status, brokerage_order_id: status === 'FAILED' ? null : 'b-order-1' }));
    expect(await failure(place())).toEqual(withCode('REFUSED', 'The broker refused this and gave no reason.'));
  });

  it.each([
    ['another stock', { universal_symbol: { id: OTHER_ID, symbol: 'APLE' } }], ['another side', { action: 'SELL' }], ['a short sale', { action: 'SELL_SHORT' }],
    ['another number of shares', { total_quantity: '20' }], ['another limit', { limit_price: '1502.5' }], ['another type', { order_type: 'Market', limit_price: null }],
    ['a stop order', { order_type: 'StopLimit' }],
  ])('is sent, with a word of warning, when the answer names %s', async (_name, change) => {
    answers[PLACE] = json(placed(change));
    expect(await place()).toEqual({ status: 'sent', brokerOrderId: 'b-order-1', url: null, message: MISMATCH });
    answers[PLACE] = json(placed({ ...change, status: 'AWAITING_USER_APPROVAL' }));
    expect(await place()).toMatchObject({ status: 'waiting', message: MISMATCH });
  });

  it('is sent, with a word of warning, when a market order has become a limit order', async () => {
    answers[PLACE] = json(placed({ order_type: 'Limit' }));
    expect(await place(MARKET)).toMatchObject({ status: 'sent', message: MISMATCH });
  });

  it('has nothing to say about what the answer leaves out, or writes in another way', async () => {
    answers[PLACE] = json({ brokerage_order_id: 'b-order-1', status: 'PENDING', universal_symbol: null });
    expect(await place()).toMatchObject({ status: 'sent', message: null });
    answers[PLACE] = json(placed({ total_quantity: '2.0000', limit_price: 150.25 }));
    expect(await place()).toMatchObject({ status: 'sent', message: null });
  });

  it.each([
    [400, { detail: 'Trade could not be placed' }, 'REFUSED', 'Trade could not be placed'],
    [402, { detail: 'The connection is disabled.', code: 3003 }, 'REFUSED', 'The connection is disabled.'],
    [403, { default_detail: 'User does not have permissions to place trades' }, 'REFUSED', 'User does not have permissions to place trades'],
    [401, {}, 'SIGN_IN_AGAIN'], [429, {}, 'RATE_LIMITED'], [409, { detail: 'Already submitted.', code: '1170' }, 'UNKNOWN_OUTCOME', UNKNOWN],
  ])('ends in the right way after a %i', async (status, body, code, message) => {
    answers[PLACE] = json(body, status);
    expect(await failure(place())).toEqual(withCode(code, message));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no answer in time', timeout], ['a 500', json({ detail: 'x' }, 500)], ['a success that is cut off', () => new Response('{"brokerage_order_id":"b1","sta')],
    ['a success with nothing in it', json({})], ['a success without an order ID', json(placed({ brokerage_order_id: null }))],
    ['a success without a status', json(placed({ status: undefined }))], ['a success in another shape', json({ order: placed() })],
  ])('is not known after %s, and is not sent a second time', async (_name, answer) => {
    answers[PLACE] = answer;
    expect(await failure(place())).toEqual(withCode('UNKNOWN_OUTCOME', UNKNOWN));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('cancel', () => {
  it('cancels one order', async () => {
    expect(await snaptrade.cancel(ctx, ACCOUNT_ID, 'b-order-1')).toBeUndefined();
    expect(requests()).toEqual([[CANCEL, { brokerage_order_id: 'b-order-1' }]]);
  });

  it('passes on why not', async () => {
    answers[CANCEL] = json({ detail: 'The order is filled.' }, 400);
    expect(await failure(snaptrade.cancel(ctx, ACCOUNT_ID, 'b-order-1'))).toEqual(withCode('REFUSED', 'The order is filled.'));
    answers[CANCEL] = timeout;
    expect(await failure(snaptrade.cancel(ctx, ACCOUNT_ID, 'b-order-1'))).toEqual(withCode('UNREACHABLE'));
  });
});

// The ID of an account comes from the reader's browser, and '..' in an address leads elsewhere.
it.each(['..', '.', '', 'a/b', 'a?b', '%2e%2e', undefined])('asks nothing for the account ID %j', async (id) => {
  for (const task of [snaptrade.listPositions(ctx, id), snaptrade.listOrders(ctx, id), snaptrade.preview(ctx, id, LIMIT), snaptrade.cancel(ctx, id, 'b-order-1')]) {
    expect(await failure(task)).toEqual(withCode('NOT_FOUND', 'This account could not be found.'));
  }
  expect(fetch).not.toHaveBeenCalled();
});

describe('portalLink', () => {
  const returnUrl = 'https://site.test/dashboard?tab=trading';
  const LINK = 'https://app.snaptrade.com/snapTrade/redeemToken?token=test-link';

  it('makes a page for one visit, to add a brokerage or to repair one', async () => {
    answers[LOGIN] = json({ redirectURI: LINK, sessionId: 's-1' });
    expect(await snaptrade.portalLink(ctx, { returnUrl, reconnect: null })).toBe(LINK);
    expect(await snaptrade.portalLink(ctx, { returnUrl, reconnect: CONNECTION_ID })).toBe(LINK);
    const body = { connectionType: 'trade-if-available', customRedirect: returnUrl };
    expect(requests()).toEqual([[LOGIN, body], [LOGIN, { ...body, reconnect: CONNECTION_ID }]]);
  });

  it.each([
    undefined, null, 5, 'javascript:alert(1)', 'http://app.snaptrade.com/x', 'https://snaptrade.com.evil.test/x', 'https://evilsnaptrade.com/x', 'https://app.snaptrade.com@evil.test/x',
  ])('does not send the reader to %j', async (redirectURI) => {
    answers[LOGIN] = json({ redirectURI });
    expect(await failure(snaptrade.portalLink(ctx, { returnUrl, reconnect: null }))).toEqual(withCode('UNREACHABLE', 'SnapTrade did not give a page to open. Please try again.'));
  });
});
