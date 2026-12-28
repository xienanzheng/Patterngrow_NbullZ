import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import moomoo from '../brokers/moomoo.js';

const API = 'https://webapi.moomoo.com';
const NOW = Date.parse('2026-12-28T15:00:00Z');
const MINUTE = 60_000;
const SECRETS = /test-access|test-confirm|test-jump/;
const ORDER_ID = '00000000-0000-4000-8000-000000000001';
const ACCOUNT_ID = '281756479194114175'; // as a number, JavaScript makes 281756479194114180 of it
const HOME = `/api/v1.0/accounts/${ACCOUNT_ID}`;
const ACCOUNTS = 'GET /api/v1.0/accounts/authorized_trd_accs';
const [FUNDS, POSITIONS, ORDERS, MOST] = ['funds', 'positions', 'orders', 'acctradinginfo'].map((what) => `GET ${HOME}/${what}`);
const [PLACE, DETAIL, CONFIRM, CANCEL] = [`POST ${HOME}/orders`, `POST ${HOME}/orders/detail`, `POST ${HOME}/order_confirm`, `DELETE ${HOME}/orders/FH1D5B797DAC864000`];
const [SEARCH, BASIC, QUOTE] = ['GET /api/v1.0/quote/search-quote', 'POST /api/v1.0/quote/stock-basicinfo', 'POST /api/v1.0/quote/stock-quote'];

const LIMIT = { symbol: 'AAPL', side: 'buy', quantity: 2, type: 'limit', limitPrice: 150.25 };
const MARKET = { ...LIMIT, type: 'market', limitPrice: null };
const FEES = 'Fees are not included. moomoo gives them after the order.';
const AWAY = 'The broker could not be reached. Please try again.';
const UNKNOWN = "The broker did not confirm this order. It may have been placed, so check the broker's own app.";
const TICK = 'Connect moomoo again and tick Market Quote, Trade Query and your account. Tick Trade Execution only if you want to send real orders from this site.';
const ALL = 'quote:read trade:read trade:write accid:123456';

const row = (change) => ({
  account_id: 281756479194114175, account_id_str: ACCOUNT_ID, security_firm: 'FUTUSG', enable_market: [1, 2, 6], univs_account_card_number: '1001283068381087',
  display_name: 'Margin Account (1087) - Securities', acc_type: 'margin', account_card_number: '1001317823161276', ...change,
});
const FUNDS_OK = {
  power: '12748.52964000', total_assets: '346207.1650', cash: '242451.68', currency: 'USD', us_cash: '1500.25', us_net_cash_power: '1200.00000000', sg_cash: '0', au_cash: '',
};
const position = (change) => ({
  position_side: 'LONG', code: 'US.AAPL', stock_name: 'Apple', qty: '10', can_sell_qty: '10', currency: 'USD', nominal_price: '124.000', cost_price: '100.000',
  cost_price_valid: true, market_val: '1240.00', pl_ratio: '24.00', pl_ratio_valid: true, pl_val: '240.0000', pl_val_valid: true, security_type: 'STOCK', open_time: 1791538873, ...change,
});
const listed = (change) => ({
  side: 'BUY', order_type: 'LIMIT', order_status: 'SUBMITTED', order_id: '2024030100000001', code: 'US.AAPL', exchange: 'US', stock_name: 'Apple Inc.', qty: '100', price: '180.000',
  currency: 'USD', create_time: 1709251200000000, dealt_qty: '0', dealt_avg_price: '0.000', last_err_msg: '', time_in_force: 'DAY', session: 'RTH', ...change,
});
const found = (change) => ({ code: 'US.AAPL', market: 'US', name: 'Apple', sec_type: 'STOCK', stock_id: 205189, ...change });
const basic = (change) => ({ code: 'US.AAPL', exchange: 'NASDAQ', name: 'Apple', state: 'NORMAL', stock_type: 'STOCK', suspension: false, lot_size: 1, ...change });
const price = (change) => ({ code: 'US.AAPL', name: 'Apple', data_time: NOW - 1000, last_price: 150.31, open_price: 149.5, prev_close_price: 149, sec_status: 'NORMAL', suspension: false, ...change });
const most = (change) => ({ max_cash_buy: '3700', max_cash_and_margin_buy: '3900', max_position_sell: '2100', max_sell_short: '4300', max_buy_back: '0', ...change });
const QUESTION = {
  s: 'error', errcode: 108330261, need_order_confirm: true, confirm_id: 'test-confirm-1',
  errmsg: 'Due to liquidity and market conditions, you may be unable to open or close positions for this security. Do you want to continue?',
};

const json = (body, status = 200) => () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const ok = (d) => json({ s: 'ok', d });
const no = (errcode, errmsg, status) => json({ s: 'error', errcode, errmsg, need_order_confirm: false }, status);
const quotes = (data) => json({ ret_code: 0, ret_msg: 'success', data });
const gateway = (code, status) => json({ code, trace_id: '385e116c10c8d386334acfc839f63251' }, status);
const timeout = () => { throw new DOMException('aborted: test-access', 'TimeoutError'); };
const withCode = (code, message) => expect.objectContaining(message === undefined ? { code } : { code, message });
const failure = async (promise) => {
  const error = await promise.then(() => null, (thrown) => thrown);
  expect(error).toMatchObject({ code: expect.any(String), message: expect.any(String) });
  expect(`${error.message} ${JSON.stringify(error.cause)}`).not.toMatch(SECRETS);
  return error;
};

let ctx;
let answers; // what each address gives
const requests = () => fetch.mock.calls.map(([url, { method, body }]) => {
  const { pathname, searchParams } = new URL(url);
  const query = Object.fromEntries(searchParams);
  return [`${method} ${pathname}`, ...(Object.keys(query).length ? [query] : []), ...(body === undefined ? [] : [JSON.parse(body)])];
});
const asked = (address) => requests().filter(([one]) => one === address);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  ctx = { credentials: { accessToken: 'test-access', scope: ALL }, isPaper: false, save: vi.fn() };
  answers = {
    [ACCOUNTS]: ok({ accounts: [row()] }), [FUNDS]: ok(FUNDS_OK), [POSITIONS]: ok([]), [ORDERS]: ok({ orders: [], page_flag: '', completed: true }),
    [SEARCH]: quotes({ items: [found()] }), [BASIC]: quotes({ basic_list: [basic()] }), [QUOTE]: quotes({ quote_list: [price()] }), [MOST]: ok(most()),
    [PLACE]: ok({ order_id: 'FH1D5B797DAC864000' }), [CONFIRM]: ok({ order_id: 'FH1D5A40DCB7B63000' }),
    [DETAIL]: ok([listed({ order_id: 'FH1D5B797DAC864000', exchange: 'US' })]), [CANCEL]: json({ s: 'ok' }),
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
  for (const [url, options] of fetch.mock.calls) {
    expect(url.startsWith(`${API}/api/v1.0/`)).toBe(true);
    expect(options).toMatchObject({ redirect: 'error', signal: expect.any(AbortSignal), headers: { Authorization: 'Bearer test-access' } });
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('signing in', () => {
  it('names the addresses, what is asked for, and what the reader has to know before and after', () => {
    expect(moomoo).toMatchObject({
      id: 'moomoo', name: 'moomoo', kind: 'oauth', terms: null,
      oauth: {
        registerUrl: `${API}/oauth2/register`, authorizeUrl: `${API}/oauth2/authorize/confirm`, tokenUrl: `${API}/oauth2/token`, revokeUrl: null,
        registration: {
          client_name: 'PatternGrow', token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
          scope: 'quote:read trade:read trade:write accid:*',
        },
        scope: 'quote:read trade:read trade:write accid:*', extra: {}, issuer: null, daysUntilSignIn: 14,
      },
      beforeSignIn: "On moomoo's page the boxes Trade Query and Trade Execution start unticked, and no account is chosen. Tick Trade Query and your account there, or this site cannot use it. Tick Trade Execution only if you want to send real orders from this site.",
      afterDisconnect: { text: expect.stringContaining('developer console'), url: 'https://open.moomoo.com/dashboard' },
    });
  });

  it.each([
    [ALL, true], ['quote:read trade:read accid:123456', true], ['quote:read', false], ['quote:read trade:write accid:123456', false], ['quote:read trade:readonly', false], ['', false],
  ])('keeps the grant "%s": %j', (scope, isKept) => {
    expect(moomoo.oauth.granted(scope)).toEqual({ ok: isKept, problem: isKept ? null : `moomoo did not let this site see an account. ${TICK}`, revoke: false });
  });

  it.each([undefined, null])('takes a grant that names nothing (%j) for what was asked for', (stated) => {
    expect(moomoo.oauth.granted(stated, 'trade:read').ok).toBe(true);
    expect(moomoo.oauth.granted(stated, 'quote:read').ok).toBe(false);
  });
});

describe('listAccounts', () => {
  const list = () => moomoo.listAccounts(ctx);

  it('has the accounts for US stocks, by the text of their ID', async () => {
    const other = '281756479194114176';
    answers[`GET /api/v1.0/accounts/${other}/funds`] = ok({ total_assets: '10', us_cash: '1', us_net_cash_power: '1' });
    answers[ACCOUNTS] = ok({ accounts: [row(), row({ enable_market: [1, 6] }), row({ enable_market: null }), row({ account_id_str: other, display_name: null })] });
    const account = {
      id: ACCOUNT_ID, name: 'Margin Account (1087) - Securities', institution: 'moomoo', lastDigits: '1087', currency: 'USD', totalValue: 346207.165, cash: 1500.25,
      buyingPower: 1200, isPaper: false, canTrade: true, reason: null, note: null,
    };
    expect(await list()).toEqual([account, { ...account, id: other, name: 'moomoo account', totalValue: 10, cash: 1, buyingPower: 1 }]);
    expect(requests()).toEqual([[ACCOUNTS], [FUNDS, { currency: 'USD' }], [`GET /api/v1.0/accounts/${other}/funds`, { currency: 'USD' }]]);
  });

  it('has none when moomoo has none', async () => {
    answers[ACCOUNTS] = ok({ accounts: null });
    expect(await list()).toEqual([]);
  });

  it('does not take an empty text for an amount of zero', async () => {
    answers[FUNDS] = ok({ ...FUNDS_OK, total_assets: '', us_cash: '', us_net_cash_power: undefined });
    expect(await list()).toEqual([expect.objectContaining({ totalValue: null, cash: null, buyingPower: null, note: null })]);
    answers[FUNDS] = ok({ ...FUNDS_OK, us_cash: '0' });
    expect(await list()).toEqual([expect.objectContaining({ cash: 0 })]);
  });

  it('still has the account when its amounts cannot be read, says so, and has the reason in the log', async () => {
    answers[FUNDS] = no(485210001, 'invalid currency');
    expect(await list()).toEqual([expect.objectContaining({ id: ACCOUNT_ID, totalValue: null, cash: null, buyingPower: null, canTrade: true, reason: null, note: 'moomoo did not give the cash and value just now. Refresh in a minute.' })]);
    expect(console.warn.mock.calls).toEqual([['Broker error REFUSED:', 'HTTP 200, code 485210001']]);
  });

  it('does not hide that the token was refused', async () => {
    answers[FUNDS] = gateway(-12102, 401);
    expect(await failure(list())).toEqual(withCode('SIGN_IN_AGAIN'));
  });

  it.each([
    [{ security_firm: 'FUTUJP' }, ALL, 'Orders for moomoo Japan accounts are not supported here.'],
    [{}, 'quote:read trade:read accid:1', `moomoo was connected without everything that orders need. ${TICK}`],
    [{}, 'trade:read trade:write accid:1', `moomoo was connected without everything that orders need. ${TICK}`],
    [{ security_firm: 'FUTUJP' }, 'trade:read', 'Orders for moomoo Japan accounts are not supported here.'],
  ])('shows an account that cannot trade, with the reason: %j, %s', async (change, scope, reason) => {
    ctx.credentials.scope = scope;
    answers[ACCOUNTS] = ok({ accounts: [row(change)] });
    expect(await list()).toEqual([expect.objectContaining({ id: ACCOUNT_ID, totalValue: 346207.165, canTrade: false, reason })]);
  });

  it.each([
    [undefined], [{ accounts: 'none' }], [[row()]], [{ accounts: [row({ account_id_str: undefined })] }],
    [{ accounts: [row({ account_id_str: 281756479194114175 })] }], [{ accounts: [row({ account_id_str: '../x' })] }],
  ])('stops at an answer of another shape: %j', async (d) => {
    answers[ACCOUNTS] = ok(d);
    expect(await failure(list())).toEqual(withCode('UNREACHABLE', AWAY));
  });
});

describe('listPositions', () => {
  const list = () => moomoo.listPositions(ctx, ACCOUNT_ID);

  it('has the US stocks and funds, and counts the others', async () => {
    answers[POSITIONS] = ok([
      position(), position({ code: 'US.BRK.B', stock_name: 'Berkshire Hathaway-B', security_type: 'STOCK' }), position({ code: 'US.SPY', security_type: 'FUND' }),
      position({ code: 'HK.00700', currency: 'HKD' }), position({ code: 'US.AAPL270115C00150000', security_type: 'OPTION' }),
    ]);
    const { rows, omitted } = await list();
    expect(rows[0]).toEqual({ symbol: 'AAPL', name: 'Apple', quantity: 10, averageCost: 100, price: 124, value: 1240, gain: 240, gainPercent: 24, currency: 'USD' });
    expect(rows.map(({ symbol }) => symbol)).toEqual(['AAPL', 'BRK-B', 'SPY']);
    expect(omitted).toBe(2);
    expect(requests()).toEqual([[POSITIONS]]);
  });

  it('leaves unknown what moomoo marks as not valid, or leaves empty', async () => {
    answers[POSITIONS] = ok([position({ cost_price_valid: false, pl_ratio_valid: false, pl_val_valid: false, nominal_price: '', market_val: '' })]);
    expect((await list()).rows).toEqual([expect.objectContaining({ quantity: 10, averageCost: null, price: null, value: null, gain: null, gainPercent: null })]);
  });

  it('shows shares sold short below zero, whichever way moomoo writes them', async () => {
    answers[POSITIONS] = ok([position({ position_side: 'SHORT' }), position({ position_side: 'SHORT', qty: '-10', market_val: '-1240.00' })]);
    const short = expect.objectContaining({ quantity: -10, value: -1240, gain: 240 });
    expect((await list()).rows).toEqual([short, short]);
  });

  it.each([[{ positions: [] }], [null], [undefined]])('does not take another shape for an empty list: %j', async (d) => {
    answers[POSITIONS] = ok(d);
    expect(await failure(list())).toEqual(withCode('UNREACHABLE', AWAY));
  });
});

describe('listOrders', () => {
  const list = () => moomoo.listOrders(ctx, ACCOUNT_ID);

  it('has the newest 25 in the words of this site', async () => {
    answers[ORDERS] = ok({ orders: [
      listed(),
      listed({ side: 'SELL', order_type: 'MARKET', order_status: 'FILLED_ALL', code: 'US.BRK.B', qty: '3', price: '0.000', dealt_qty: '3', dealt_avg_price: '501.250' }),
      listed({ create_time: null }),
    ] });
    expect(await list()).toEqual([
      { id: '2024030100000001', symbol: 'AAPL', side: 'buy', quantity: 100, type: 'limit', limitPrice: 180, status: 'open', filledQuantity: 0, averagePrice: null,
        submittedAt: '2024-03-01T00:00:00.000Z', canCancel: true },
      expect.objectContaining({ symbol: 'BRK-B', side: 'sell', type: 'market', limitPrice: null, status: 'filled', filledQuantity: 3, averagePrice: 501.25, canCancel: false }),
      expect.objectContaining({ submittedAt: null }),
    ]);
    expect(requests()).toEqual([[ORDERS, { trd_market: 'US', page_size: '25' }]]);
  });

  it.each([
    ['WAITING_SUBMIT', 'open', true], ['SUBMITTING', 'open', true], ['SUBMITTED', 'open', true], ['FILLED_PART', 'partly filled', true], ['FILLED_ALL', 'filled', false],
    ['CANCELLED_PART', 'cancelled', false], ['CANCELLED_ALL', 'cancelled', false], ['FAILED', 'rejected', false], ['DISABLED', 'other', false], ['SOMETHING_NEW', 'other', false],
  ])('calls %s "%s"', async (theirs, status, canCancel) => {
    answers[ORDERS] = ok({ orders: [listed({ order_status: theirs })] });
    expect(await list()).toEqual([expect.objectContaining({ status, canCancel })]);
  });

  it.each([[{ orders: null }], [[]], [undefined]])('does not take another shape for an empty list: %j', async (d) => {
    answers[ORDERS] = ok(d);
    expect(await failure(list())).toEqual(withCode('UNREACHABLE', AWAY));
  });
});

describe('preview', () => {
  const preview = (change) => moomoo.preview(ctx, ACCOUNT_ID, { ...LIMIT, ...change });

  it('asks what the order would be, and places nothing', async () => {
    expect(await preview()).toEqual({
      instrument: { symbol: 'AAPL', name: 'Apple', exchange: 'NASDAQ', currency: 'USD' }, price: 150.31, fees: null, warnings: [FEES], expiresAt: null, ref: { code: 'US.AAPL' },
    });
    expect(requests()).toEqual([
      [SEARCH, { keyword: 'AAPL', page_size: '100' }], [BASIC, { code_list: ['US.AAPL'] }], [QUOTE, { code_list: ['US.AAPL'] }],
      [MOST, { code: 'US.AAPL', order_type: 'LIMIT', price: '150.25', session: 'RTH' }], [FUNDS, { currency: 'USD' }],
    ]);
  });

  it('asks for the most of a market order without a price', async () => {
    await preview(MARKET);
    expect(asked(MOST)).toEqual([[MOST, { code: 'US.AAPL', order_type: 'MARKET', session: 'RTH' }]]);
  });

  it('finds a share class in the spelling of moomoo', async () => {
    answers[SEARCH] = quotes({ items: [found({ code: 'US.BRK.A' }), found({ code: 'US.BRK.B' })] });
    answers[BASIC] = quotes({ basic_list: [basic({ code: 'US.BRK.B', name: 'Berkshire Hathaway-B', exchange: 'NYSE' })] });
    answers[QUOTE] = quotes({ quote_list: [price({ code: 'US.BRK.B' })] });
    expect(await preview({ symbol: 'BRK-B' })).toMatchObject({ instrument: { symbol: 'BRK-B', name: 'Berkshire Hathaway-B', exchange: 'NYSE' }, ref: { code: 'US.BRK.B' } });
    expect(asked(SEARCH)).toEqual([[SEARCH, { keyword: 'BRK.B', page_size: '100' }]]);
  });

  it('takes a fund', async () => {
    answers[SEARCH] = quotes({ items: [found({ sec_type: 'ETF' })] });
    answers[BASIC] = quotes({ basic_list: [basic({ stock_type: 'ETF' })] });
    expect(await preview()).toMatchObject({ ref: { code: 'US.AAPL' } });
  });

  it.each([
    ['nothing', []], ['another stock', [found({ code: 'US.AAPB' })]], ['another market', [found({ code: 'HK.AAPL', market: 'HK' })]], ['another market with the same code', [found({ market: 'CA' })]], ['a warrant', [found({ sec_type: 'WARRANT' })]],
    ['two codes for one ticker', [found({ code: 'US.BRK.B' }), found({ code: 'US.BRK/B' })], 'BRK-B'],
  ])('refuses when the search finds %s', async (_name, items, symbol = 'AAPL') => {
    answers[SEARCH] = quotes({ items });
    expect(await failure(preview({ symbol }))).toEqual(withCode('NOT_TRADABLE', `moomoo did not find one clear US stock or fund for ${symbol}.`));
    expect(requests()).toHaveLength(1);
  });

  it.each([
    [[]], [[basic({ code: 'US.AAPB' })]], [[basic({ state: 'SUSPENDED' })]], [[basic({ suspension: true })]], [[basic({ suspension: undefined })]], [[basic({ stock_type: 'WARRANT' })]],
  ])('refuses what moomoo does not call a normal stock: %j', async (list) => {
    answers[BASIC] = quotes({ basic_list: list });
    expect(await failure(preview())).toEqual(withCode('NOT_TRADABLE', 'AAPL cannot be traded at moomoo at the moment.'));
  });

  it.each([
    ['0, which is not a price', [price({ last_price: 0 })]], ['no quote', []], ['one of another stock', [price({ code: 'US.AAPB' })]], ['no time', [price({ data_time: 0 })]],
    ['a time that is no time', [price({ data_time: 1.79e18 })]], ['a time to come', [price({ data_time: NOW * 1000 })]],
  ])('has no price when moomoo gives %s', async (_name, list) => {
    answers[QUOTE] = quotes({ quote_list: list });
    expect(await preview()).toMatchObject({ price: null });
  });

  it('says when the price is old, and takes no market order at it', async () => {
    answers[QUOTE] = quotes({ quote_list: [price({ data_time: NOW - 5 * MINUTE })] });
    expect(await preview(MARKET)).toMatchObject({ price: 150.31, warnings: [FEES] });
    answers[QUOTE] = quotes({ quote_list: [price({ data_time: NOW - 6 * MINUTE })] });
    expect(await preview()).toMatchObject({ price: 150.31, warnings: [FEES, 'This price is from Dec 28, 2026, 9:54 AM in New York. The stock may cost more or less now.'] });
    expect(await failure(preview(MARKET))).toEqual(withCode('REFUSED',
      'The last price for AAPL is from Dec 28, 2026, 9:54 AM in New York. That is too old for a market order. Use a limit order.'));
  });

  it("takes yesterday's close for no price of today, just after the market has opened", async () => {
    vi.setSystemTime('2026-12-28T14:30:20Z'); // 20 seconds after it
    const close = price({ last_price: 149, open_price: 0, data_time: Date.parse('2026-12-24T18:00:00Z') });
    answers[QUOTE] = quotes({ quote_list: [close], skipped: [] });
    expect(await preview()).toMatchObject({ price: 149, warnings: [FEES, 'This price is from Dec 24, 2026, 1:00 PM in New York. The stock may cost more or less now.'] });
    expect(await failure(preview(MARKET))).toEqual(withCode('REFUSED', 'AAPL has not traded today yet, so there is no price for a market order. Use a limit order.'));
    answers[QUOTE] = quotes({ quote_list: [{ ...close, data_time: Date.now() - 1000 }] }); // whatever its time says
    expect(await failure(preview(MARKET))).toEqual(withCode('REFUSED', 'AAPL has not traded today yet, so there is no price for a market order. Use a limit order.'));
  });

  it('has no price for a stock that moomoo skips', async () => {
    answers[QUOTE] = json({ ret_code: 0, ret_msg: 'success', data: { quote_list: [] }, skipped: [{ code: 'US.AAPL', reason: 'permission_denied' }] });
    expect(await preview(MARKET)).toMatchObject({ price: null });
  });

  describe('of an order that would borrow', () => {
    beforeEach(() => { answers[FUNDS] = ok({ ...FUNDS_OK, us_net_cash_power: '1000000' }); });

    it.each([
      ['buy', { max_cash_buy: '37.9' }, 37, 'With the cash in this account you can buy at most 37 shares of AAPL. This site sends no orders with borrowed money.'],
      ['buy', { max_cash_buy: '1' }, 1, 'With the cash in this account you can buy at most 1 share of AAPL. This site sends no orders with borrowed money.'],
      ['sell', { max_position_sell: '10' }, 10, 'You can sell at most 10 shares of AAPL from this account. This site sells no borrowed shares.'],
    ])('lets a %s go up to %j', async (side, change, max, message) => {
      answers[MOST] = ok(most(change));
      expect(await preview({ side, quantity: max })).toMatchObject({ ref: { code: 'US.AAPL' } });
      expect(await failure(preview({ side, quantity: max + 1 }))).toEqual(withCode('REFUSED', message));
    });

    it.each([
      ['buy', { max_cash_buy: '' }], ['buy', { max_cash_buy: null }], ['buy', { max_cash_buy: undefined }], ['sell', { max_position_sell: '' }],
    ])('refuses a %s when moomoo does not say how much is possible (%j)', async (side, change) => {
      answers[MOST] = ok(most(change));
      expect(await failure(preview({ side }))).toEqual(withCode('REFUSED', 'moomoo did not say how many shares of AAPL this account can trade without borrowing, so this order cannot be sent.'));
    });

    it('refuses everything when moomoo has nothing', async () => {
      answers[MOST] = ok(most({ max_cash_buy: '0' }));
      expect(await failure(preview({ quantity: 1 }))).toEqual(withCode('REFUSED', 'With the cash in this account you can buy at most 0 shares of AAPL. This site sends no orders with borrowed money.'));
      answers[MOST] = ok(undefined);
      expect(await failure(preview())).toEqual(withCode('REFUSED'));
    });
  });

  describe('of a purchase without enough US dollars', () => {
    const NO_DOLLARS = 'This account does not have enough US dollars for this order. It has $0.00. This site sends no orders with borrowed money. You can change money into US dollars in the moomoo app first.';
    const has = (dollars) => { answers[FUNDS] = ok({ ...FUNDS_OK, us_net_cash_power: dollars }); };

    it('refuses it, whatever moomoo says it could be for', async () => {
      has('0.00000000');
      expect(await failure(preview())).toEqual(withCode('REFUSED', NO_DOLLARS));
      expect(await preview({ side: 'sell' })).toMatchObject({ price: 150.31 });
      expect(asked(FUNDS)).toHaveLength(1); // a sale needs none
    });

    it('counts a limit order at its limit, and a market order at 2% above the last price', async () => {
      has('300.50');
      expect(await preview()).toMatchObject({ price: 150.31 });
      has('300.49');
      expect(await failure(preview())).toEqual(withCode('REFUSED', NO_DOLLARS.replace('$0.00', '$300.49')));
      has('306.64'); // 2 shares at 150.31 and 2% are 306.6324
      expect(await preview(MARKET)).toMatchObject({ price: 150.31 });
      has('306.63');
      expect(await failure(preview(MARKET))).toEqual(withCode('REFUSED',
        'This account does not have enough US dollars for this order. It has $306.63. A market order can cost more than the last price, so this site counts 2% more for it. This site sends no orders with borrowed money. You can change money into US dollars in the moomoo app first.'));
    });

    it.each([['leaves the figure empty', ok({ ...FUNDS_OK, us_net_cash_power: '' })], ['leaves it out', ok({ total_assets: '1' })], ['does not answer', timeout]])('goes by the most it could be for alone when moomoo %s', async (_name, answer) => {
      answers[FUNDS] = answer;
      expect(await preview()).toMatchObject({ price: 150.31 });
      answers[MOST] = ok(most({ max_cash_buy: '1' }));
      expect(await failure(preview())).toEqual(withCode('REFUSED', 'With the cash in this account you can buy at most 1 share of AAPL. This site sends no orders with borrowed money.'));
    });

    it('does not hide that the token was refused', async () => {
      answers[FUNDS] = gateway(-12102, 401);
      expect(await failure(preview())).toEqual(withCode('SIGN_IN_AGAIN'));
    });
  });

  it('never asks about an account whose ID is not one', async () => {
    for (const id of ['..', '1/2', '', undefined, 'abc']) expect(await failure(moomoo.listPositions(ctx, id))).toEqual(withCode('NOT_FOUND', 'This account could not be found.'));
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('checkFunds', () => {
  const check = (change) => moomoo.checkFunds(ctx, ACCOUNT_ID, { ...LIMIT, ...change }, { price: 150.31, ref: { code: 'US.AAPL' } });

  it('asks once more how much this very order could be for, with the code of the preview', async () => {
    await check();
    await check(MARKET);
    expect(requests()).toEqual([
      [MOST, { code: 'US.AAPL', order_type: 'LIMIT', price: '150.25', session: 'RTH' }], [FUNDS, { currency: 'USD' }],
      [MOST, { code: 'US.AAPL', order_type: 'MARKET', session: 'RTH' }], [FUNDS, { currency: 'USD' }],
    ]);
  });

  it('counts a market order at the price of now', async () => {
    answers[FUNDS] = ok({ ...FUNDS_OK, us_net_cash_power: '306.63' });
    expect(await failure(check(MARKET))).toEqual(withCode('REFUSED', expect.stringContaining('It has $306.63. A market order can cost more')));
    answers[FUNDS] = ok({ ...FUNDS_OK, us_net_cash_power: '306.64' });
    expect(await check(MARKET)).toBeUndefined();
  });

  it('refuses what the cash or the shares do not cover any more', async () => {
    answers[MOST] = ok(most({ max_cash_buy: '1', max_position_sell: '0' }));
    expect(await failure(check())).toEqual(withCode('REFUSED', 'With the cash in this account you can buy at most 1 share of AAPL. This site sends no orders with borrowed money.'));
    expect(await failure(check({ side: 'sell' }))).toEqual(withCode('REFUSED', 'You can sell at most 0 shares of AAPL from this account. This site sells no borrowed shares.'));
  });
});

describe('latestPrice', () => {
  const latest = (code = 'US.BRK.B') => moomoo.latestPrice(ctx, ACCOUNT_ID, { instrument: { symbol: 'BRK-B' }, ref: { code } });

  it('is the last price of the code in the preview', async () => {
    answers[QUOTE] = quotes({ quote_list: [price({ code: 'US.BRK.B', last_price: 501.5 })] });
    expect(await latest()).toBe(501.5);
    expect(requests()).toEqual([[QUOTE, { code_list: ['US.BRK.B'] }]]);
    answers[QUOTE] = quotes({ quote_list: [] });
    expect(await latest()).toBeNull();
  });

  it('refuses one that is too old', async () => {
    answers[QUOTE] = quotes({ quote_list: [price({ code: 'US.BRK.B', data_time: NOW - 6 * MINUTE })] });
    expect(await failure(latest())).toEqual(withCode('REFUSED',
      'The last price for BRK-B is from Dec 28, 2026, 9:54 AM in New York. That is too old for a market order. Use a limit order.'));
  });

  it('refuses one from before the first trade of the day', async () => {
    answers[QUOTE] = quotes({ quote_list: [price({ code: 'US.BRK.B', open_price: 0 })] });
    expect(await failure(latest())).toEqual(withCode('REFUSED', 'BRK-B has not traded today yet, so there is no price for a market order. Use a limit order.'));
  });
});

describe('what a failure means', () => {
  it.each([
    ['the token is over', gateway(-12102, 401), 'SIGN_IN_AGAIN'], ['the token is wrong', gateway(-12006, 401), 'SIGN_IN_AGAIN'], ['the token is wrong, with a 200', gateway(-12006), 'SIGN_IN_AGAIN'],
    ['a 401 without a code', json({}, 401), 'SIGN_IN_AGAIN'], ['blocked by a policy', gateway(-12009, 439), 'REFUSED', `moomoo did not allow this. ${TICK}`],
    ['too many requests', gateway(-12011, 429), 'RATE_LIMITED'], ['a gateway without an answer', gateway(-12301, 504), 'UNREACHABLE', AWAY],
    ['no answer', timeout, 'UNREACHABLE', AWAY], ['a 500', json('<html>', 500), 'UNREACHABLE', AWAY], ['no JSON', json('<html>'), 'UNREACHABLE', AWAY], ['null', json('null'), 'UNREACHABLE', AWAY],
    ['neither ok nor error', json({ d: [] }), 'UNREACHABLE', AWAY], ['another 4xx', json('', 404), 'REFUSED'],
    ['a market that is not switched on', no(344, 'Trading for this market not activated.'), 'REFUSED', 'Trading for this market not activated. Switch on US stocks in the moomoo app first.'],
    ['no permission', no(485210003, 'No permission to use the read interface'), 'REFUSED', `No permission to use the read interface. ${TICK}`],
    ['a wrong value', no(485210001, 'invalid currency', 400), 'REFUSED', 'invalid currency'], ['no reason', no(1, ''), 'REFUSED', 'The broker refused this and gave no reason.'],
  ])('of a trading request: %s', async (_name, answer, code, message) => {
    answers[POSITIONS] = answer;
    expect(await failure(moomoo.listPositions(ctx, ACCOUNT_ID))).toEqual(withCode(code, message));
    expect(requests()).toHaveLength(1);
  });

  it.each([
    [-3, 'invalid parameter', 'REFUSED', 'invalid parameter'], [-5, 'internal error', 'UNREACHABLE', AWAY], [-7, 'invalid symbol', 'REFUSED', 'invalid symbol'],
    [-9, 'permission denied', 'REFUSED', `permission denied. ${TICK}`], [-11, 'rate limit exceeded', 'RATE_LIMITED'], [-13, 'limiter down', 'RATE_LIMITED'], [undefined, 'success', 'UNREACHABLE', AWAY],
    ['0', 'success', 'UNREACHABLE', AWAY],
  ])('of a request for prices: ret_code %j', async (retCode, text, code, message) => {
    answers[SEARCH] = json({ ret_code: retCode, ret_msg: text, data: null });
    expect(await failure(moomoo.preview(ctx, ACCOUNT_ID, LIMIT))).toEqual(withCode(code, message));
    expect(requests()).toHaveLength(1);
  });

  it.each([[null], [{}], [{ items: null }]])('of prices in another shape: %j', async (data) => {
    answers[SEARCH] = quotes(data);
    expect(await failure(moomoo.preview(ctx, ACCOUNT_ID, LIMIT))).toEqual(withCode('UNREACHABLE', AWAY));
  });

  it('is logged with its code, and the ID that moomoo asks for', async () => {
    answers[POSITIONS] = gateway(-12301, 504);
    const { cause } = await failure(moomoo.listPositions(ctx, ACCOUNT_ID));
    expect(cause).toEqual({ code: 'HTTP 504, code -12301, trace 385e116c10c8d386334acfc839f63251' });
  });
});

describe('place', () => {
  const place = (change) => moomoo.place(ctx, ACCOUNT_ID, { ...LIMIT, ...change }, { ref: { code: 'US.AAPL' } }, ORDER_ID);

  it('sends the order once, for the day and regular hours, with its own ID', async () => {
    expect(await place()).toEqual({ status: 'sent', brokerOrderId: 'FH1D5B797DAC864000', url: null });
    expect(requests()).toEqual([[PLACE, {
      code: 'US.AAPL', qty: '2', price: '150.25', side: 'BUY', order_type: 'LIMIT', time_in_force: 'DAY', session: 'RTH', client_request_id: ORDER_ID,
    }]]);
  });

  it('leaves the price out of a market order', async () => {
    await place({ ...MARKET, side: 'sell' });
    expect(requests()).toEqual([[PLACE, { code: 'US.AAPL', qty: '2', side: 'SELL', order_type: 'MARKET', time_in_force: 'DAY', session: 'RTH', client_request_id: ORDER_ID }]]);
  });

  it.each([[190, '190.00'], [190.5, '190.50'], [1, '1.00'], [0.1234, '0.1234'], [0.5, '0.5000'], [1000000000, '1000000000.00']])('writes a price of %d as %s', async (limitPrice, text) => {
    await place({ limitPrice, quantity: 1000000000 });
    expect(requests()[0][1]).toMatchObject({ price: text, qty: '1000000000' });
  });

  it('passes on a question, and keeps what answers it for the server', async () => {
    answers[PLACE] = json(QUESTION);
    expect(await place()).toEqual({ status: 'question', question: QUESTION.errmsg, ref: { code: 'US.AAPL', confirmId: 'test-confirm-1' } });
    expect(requests()).toHaveLength(1);
  });

  const LONG = `${'Continue? '.repeat(29)}Continue?!`; // 300 characters
  const PRICED = 'US.AAPL:150.25 is far from the last price. Do you want to continue?';
  it.each([
    ['with a stock and its price', PRICED, PRICED],
    ['of 300 characters', LONG, LONG], ['of 301', `${LONG}!`, null], ['of 300 and the tags around them', `<p>${LONG}</p>`, LONG],
    // What looks like an address or a key can also be the order itself, and then the reader would not see what the yes is for.
    ['with an order that looks like a password and a host', 'Buy:100@US.AAPL is far from the last price. Do you want to continue?', null],
    ['with an order that looks like a path and a query', 'Sell/short?Type=short of US.AAPL. Do you want to continue?', null],
    ['with a link right before Chinese words', '详情见https://www.moomoo.com/risk，此订单将卖出您的全部持仓，是否继续？', '详情见 ，此订单将卖出您的全部持仓，是否继续？'],
    ['with a link', 'This fund is risky, see https://www.moomoo.com/test-risk for more. Continue?', 'This fund is risky, see for more. Continue?'],
    ['that comes at the end of a long text', `${'This fund is risky. '.repeat(20)}Do you want to continue?`, null],
  ])('offers a yes only to a question that is shown as a whole: one %s', async (_name, errmsg, question) => {
    answers[PLACE] = json({ ...QUESTION, errmsg });
    answers[CONFIRM] = answers[PLACE];
    for (const ask of [place, () => moomoo.answer(ctx, ACCOUNT_ID, { code: 'US.AAPL', confirmId: 'test-confirm-0' }, ORDER_ID)]) {
      if (question) expect(await ask()).toMatchObject({ status: 'question', question });
      else expect(await failure(ask())).toEqual(withCode('REFUSED', 'moomoo asked a question that cannot be shown here in full. Nothing was sent. Place this order in the moomoo app.'));
    }
  });

  it('asks in its own words when moomoo gives none', async () => {
    answers[PLACE] = json({ ...QUESTION, errmsg: '' });
    expect(await place()).toMatchObject({ status: 'question', question: 'moomoo wants you to confirm this order once more, and gave no reason.' });
  });

  it('puts the question first, then the page, then the order ID', async () => {
    answers[PLACE] = json({ ...QUESTION, jump_url: 'https://www.moomoo.com/test-jump', d: { order_id: 'x' } });
    expect(await place()).toMatchObject({ status: 'question' });
    answers[PLACE] = json({ s: 'ok', jump_url: 'https://www.moomoo.com/test-jump', d: { order_id: 'x' } });
    expect(await place()).toMatchObject({ status: 'waiting' });
  });

  it.each([
    'https://www.moomoo.com/trade/confirm?id=test-jump', 'https://moomoo.com/test-jump', 'https://a.b.futunn.com/test-jump', 'https://futunn.com/test-jump',
  ])('gives the page to open at %s', async (url) => {
    answers[PLACE] = json({ s: 'error', errcode: 5, errmsg: 'Please finish this in your browser.', jump_url: url });
    expect(await place()).toEqual({ status: 'waiting', brokerOrderId: null, url, message: 'Please finish this in your browser.' });
  });

  it.each([
    'http://www.moomoo.com/test-jump', 'https://moomoo.com.evil.test/test-jump', 'https://evilmoomoo.com/test-jump', 'https://moomoo.com@evil.test/test-jump',
    'https://evil.test/moomoo.com/test-jump', 'javascript:alert("moomoo.com")', 'moomoo.com/test-jump', '//moomoo.com/test-jump', 5,
  ])('does not give a page at %s, and says where to look', async (url) => {
    answers[PLACE] = json({ s: 'error', errmsg: 'Please finish this in your browser.', jump_url: url });
    expect(await place()).toEqual({
      status: 'waiting', brokerOrderId: null, url: null,
      message: 'Please finish this in your browser. moomoo gave no page that this site can open. Look for this order in the moomoo app.',
    });
  });

  it.each([
    ['money', no(77, 'Not enough buying power.'), 'REFUSED', 'Not enough buying power.'],
    ['a market that is not switched on', no(344, 'Trading for this market not activated.'), 'REFUSED', 'Trading for this market not activated. Switch on US stocks in the moomoo app first.'],
    ['no permission', no(485210003, 'No permission to use the transaction interface'), 'REFUSED', `No permission to use the transaction interface. ${TICK}`],
    ['an error in a 400', no(485210001, 'invalid order_type', 400), 'REFUSED', 'invalid order_type'],
    ['a policy', gateway(-12009, 439), 'REFUSED', `moomoo did not allow this. ${TICK}`],
    ['a 4xx without a word', json('', 400), 'REFUSED', 'The broker refused this and gave no reason.'],
    ['too many requests', gateway(-12011, 429), 'RATE_LIMITED'], ['a token that is over', gateway(-12102, 401), 'SIGN_IN_AGAIN'],
  ])('was not placed because of %s', async (_name, answer, code, message) => {
    answers[PLACE] = answer;
    expect(await failure(place())).toEqual(withCode(code, message));
    expect(requests()).toHaveLength(1);
  });

  it.each([
    ['no answer', timeout], ['a gateway without an answer', gateway(-12301, 504)], ['that code with a 200', gateway(-12301)], ['another code of the gateway', gateway(-12999)],
    ['a 500', json('<html>', 500)], ['a 500 that calls itself an error', no(5, 'Please try again.', 500)], ['no JSON', json('<html>')], ['null', json('null')],
    ['ok without an order ID', ok({})], ['ok without anything', json({ s: 'ok' })], ['an order ID that is no text', ok({ order_id: 5 })], ['an empty order ID', ok({ order_id: '' })],
    ['an error with an order ID', json({ s: 'error', errmsg: 'No.', d: { order_id: 'x' } })], ['another word', json({ s: 'pending' })],
    ['a question that cannot be answered', json({ ...QUESTION, confirm_id: undefined })],
  ])('is not known after %s, and nothing is sent again', async (_name, answer) => {
    answers[PLACE] = answer;
    expect(await failure(place())).toEqual(withCode('UNKNOWN_OUTCOME', UNKNOWN));
    expect(requests()).toHaveLength(1);
  });
});

describe('answer', () => {
  const answer = () => moomoo.answer(ctx, ACCOUNT_ID, { code: 'US.AAPL', confirmId: 'test-confirm-1' }, ORDER_ID);

  it('says yes to the question, and does not place the order again', async () => {
    expect(await answer()).toEqual({ status: 'sent', brokerOrderId: 'FH1D5A40DCB7B63000', url: null });
    expect(requests()).toEqual([[CONFIRM, { confirm_id: 'test-confirm-1' }]]);
  });

  it('can lead to a second question, and then to the order', async () => {
    answers[CONFIRM] = json({ ...QUESTION, errmsg: 'Are you sure?', confirm_id: 'test-confirm-2' });
    const { status, question, ref } = await answer();
    expect([status, question, ref]).toEqual(['question', 'Are you sure?', { code: 'US.AAPL', confirmId: 'test-confirm-2' }]);
    answers[CONFIRM] = ok({ order_id: 'FH1D5A40DCB7B63000' });
    expect(await moomoo.answer(ctx, ACCOUNT_ID, ref, ORDER_ID)).toMatchObject({ status: 'sent' });
    expect(asked(CONFIRM).map(([, body]) => body.confirm_id)).toEqual(['test-confirm-1', 'test-confirm-2']);
    expect(asked(PLACE)).toEqual([]);
  });

  it('can lead to a page, a refusal, or nobody knowing', async () => {
    answers[CONFIRM] = json({ s: 'error', jump_url: 'https://www.moomoo.com/test-jump' });
    expect(await answer()).toEqual({ status: 'waiting', brokerOrderId: null, url: 'https://www.moomoo.com/test-jump', message: null });
    answers[CONFIRM] = no(9, 'The confirmation has expired.');
    expect(await failure(answer())).toEqual(withCode('REFUSED', 'The confirmation has expired.'));
    answers[CONFIRM] = timeout;
    expect(await failure(answer())).toEqual(withCode('UNKNOWN_OUTCOME', UNKNOWN));
    expect(requests()).toHaveLength(3);
  });
});

describe('cancel', () => {
  const cancel = (id = 'FH1D5B797DAC864000') => moomoo.cancel(ctx, ACCOUNT_ID, id);

  it('looks at the order in the US first, and cancels it at the exchange that the order names', async () => {
    answers[DETAIL] = ok([listed({ order_id: 'other' }), listed({ order_id: 'FH1D5B797DAC864000', exchange: 'US_OTC' })]);
    expect(await cancel()).toBeUndefined();
    expect(requests()).toEqual([[DETAIL, { exchange: 'US', order_ids: ['FH1D5B797DAC864000'] }], [CANCEL, { exchange: 'US_OTC' }]]);
  });

  it('passes on that it is too late', async () => {
    const late = 'No further amendment/cancellation is allowed because your order has been filled or amended.';
    answers[CANCEL] = no(100003, late);
    expect(await failure(cancel())).toEqual(withCode('REFUSED', late));
  });

  it.each([[[]], [[listed({ order_id: 'other' })]], [[listed({ order_id: 'FH1D5B797DAC864000', exchange: undefined })]]])('cancels nothing when moomoo does not show the order: %j', async (orders) => {
    answers[DETAIL] = ok(orders);
    expect(await failure(cancel())).toEqual(withCode('NOT_FOUND', 'This order could not be found.'));
    expect(asked(CANCEL)).toEqual([]);
  });

  it('asks nothing about an ID that is none', async () => {
    for (const id of ['.', '..', '1/2', '', undefined]) expect(await failure(cancel(id ?? ''))).toEqual(withCode('NOT_FOUND'));
    expect(fetch).not.toHaveBeenCalled();
  });
});
