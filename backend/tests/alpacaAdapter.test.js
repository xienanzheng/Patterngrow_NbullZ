import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import alpaca from '../brokers/alpaca.js';

const CREDENTIALS = { keyId: 'test-key-id-0000000001', secretKey: 'test-secret-value-0000000000000000000001' };
const PAPER = { credentials: CREDENTIALS, isPaper: true };
const LIVE = { credentials: CREDENTIALS, isPaper: false };
const PAPER_API = 'https://paper-api.alpaca.markets';
const LIVE_API = 'https://api.alpaca.markets';
const PRICE_OF = (symbol) => `https://data.alpaca.markets/v2/stocks/${symbol}/trades/latest?feed=iex`;
const ORDER_ID = '00000000-0000-4000-8000-000000000001';

const LIMIT = { symbol: 'AAPL', side: 'buy', quantity: 2, type: 'limit', limitPrice: 190.5 };
const PREVIEW = { instrument: { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', currency: 'USD' }, price: 191, fees: null, ref: {} };
const ACCOUNT = {
  id: 'acc-1', account_number: 'PA3TEST1234', status: 'ACTIVE', currency: 'USD', equity: '10250.50', cash: '-12.25', buying_power: '20000',
  trading_blocked: false, account_blocked: false, trade_suspended_by_user: false,
};

const json = (body, status = 200) => () => new Response(JSON.stringify(body), { status });
const timeout = () => { throw new DOMException(`The operation was aborted: ${CREDENTIALS.secretKey}`, 'TimeoutError'); };
const lost = () => { throw new TypeError(`fetch failed: ${CREDENTIALS.secretKey}`); };
const withCode = (code, message) => expect.objectContaining(message ? { code, message } : { code });

let answers; // what each address gives
const requests = () => fetch.mock.calls.map(([url, { method, headers, body, redirect, signal }]) => {
  expect(headers).toEqual({ 'APCA-API-KEY-ID': CREDENTIALS.keyId, 'APCA-API-SECRET-KEY': CREDENTIALS.secretKey, 'Content-Type': 'application/json' });
  expect(signal).toBeInstanceOf(AbortSignal);
  expect(redirect).toBe('error');
  return [method, url, ...(body === undefined ? [] : [JSON.parse(body)])];
});
const failure = async (promise) => {
  const error = await promise.then(() => null, (thrown) => thrown);
  expect(error).toMatchObject({ code: expect.any(String), message: expect.any(String) });
  expect(`${error.message} ${error.cause?.message}`).not.toMatch(/test-key|test-secret/);
  return error;
};

beforeEach(() => {
  answers = {};
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (!answers[url]) throw new Error(`No answer for ${url}`);
    return answers[url]();
  });
  for (const method of ['log', 'info', 'warn', 'error']) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  for (const method of ['log', 'info', 'warn', 'error']) expect(JSON.stringify(console[method].mock.calls)).not.toMatch(/test-key|test-secret/);
  vi.restoreAllMocks();
});

it('says what a reader has to enter', () => {
  expect(alpaca).toMatchObject({
    id: 'alpaca', name: 'Alpaca', kind: 'keys',
    fields: [{ name: 'keyId', label: 'Key ID', secret: false }, { name: 'secretKey', label: 'Secret key', secret: true }],
    terms: null,
  });
});

describe('verify', () => {
  const [paper, live] = [`${PAPER_API}/v2/account`, `${LIVE_API}/v2/account`];

  it('knows paper keys without asking the live address', async () => {
    answers = { [paper]: json(ACCOUNT) };
    expect(await alpaca.verify(CREDENTIALS)).toEqual({ isPaper: true, label: 'Practice account' });
    expect(requests()).toEqual([['GET', paper]]);
  });

  it.each([401, 403])('tries the live address when the paper one refuses the keys (%i)', async (status) => {
    answers = { [paper]: json({ message: 'forbidden.' }, status), [live]: json(ACCOUNT) };
    expect(await alpaca.verify(CREDENTIALS)).toEqual({ isPaper: false, label: 'Real account' });
    expect(requests()).toEqual([['GET', paper], ['GET', live]]);
  });

  it('refuses keys that neither knows', async () => {
    answers = { [paper]: json({ message: 'unauthorized.' }, 401), [live]: json({ message: 'forbidden.' }, 403) };
    expect(await failure(alpaca.verify(CREDENTIALS))).toEqual(withCode('REFUSED', 'Alpaca did not accept these keys. Check the key ID and the secret key.'));
  });

  it('does not guess when an address cannot be reached', async () => {
    answers = { [paper]: timeout, [live]: json(ACCOUNT) };
    expect(await failure(alpaca.verify(CREDENTIALS))).toEqual(withCode('UNREACHABLE'));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('listAccounts', () => {
  const url = `${PAPER_API}/v2/account`;

  it('turns amounts as text into numbers', async () => {
    answers = { [url]: json(ACCOUNT), [`${LIVE_API}/v2/account`]: json({ ...ACCOUNT, buying_power: null, cash: '', equity: 'n/a' }) };
    const account = {
      id: 'acc-1', name: 'Practice account', institution: 'Alpaca', lastDigits: '1234', currency: 'USD',
      totalValue: 10250.5, cash: -12.25, buyingPower: 20000, isPaper: true, canTrade: true, reason: null, note: null,
    };
    expect(await alpaca.listAccounts(PAPER)).toEqual([account]);
    expect(await alpaca.listAccounts(LIVE)).toEqual([{ ...account, name: 'Real account', isPaper: false, totalValue: null, cash: null, buyingPower: null }]);
    expect(requests()).toEqual([['GET', url], ['GET', `${LIVE_API}/v2/account`]]);
  });

  it.each([{ status: 'ONBOARDING' }, { status: undefined }, { trading_blocked: true }, { account_blocked: true }, { trade_suspended_by_user: true }])(
    'cannot trade with %j', async (change) => {
      answers = { [url]: json({ ...ACCOUNT, ...change }) };
      expect(await alpaca.listAccounts(PAPER)).toEqual([expect.objectContaining({ canTrade: false, reason: 'Alpaca does not allow orders in this account at the moment.' })]);
    },
  );
});

describe('listPositions and listOrders', () => {
  const positions = `${LIVE_API}/v2/positions`;
  const orders = `${LIVE_API}/v2/orders?status=all&limit=25&direction=desc`;

  it('reads positions in the spelling of this site, and counts what is no stock', async () => {
    const held = { asset_class: 'us_equity', qty: '1.5', avg_entry_price: '400', current_price: '410.2', market_value: '615.3', unrealized_pl: '15.3', unrealized_plpc: '0.025' };
    answers = {
      [positions]: json([
        { ...held, symbol: 'BRK.B' }, { ...held, symbol: 'BTCUSD', asset_class: 'crypto' }, { ...held, symbol: 'AAPL270115C00200000', asset_class: 'us_option' },
        { ...held, symbol: 'AAPL', qty: '-3', avg_entry_price: '190', current_price: null, market_value: null, unrealized_pl: null, unrealized_plpc: null },
      ]),
    };
    expect(await alpaca.listPositions(LIVE, 'acc-1')).toEqual({ omitted: 2, rows: [
      { symbol: 'BRK-B', name: null, quantity: 1.5, averageCost: 400, price: 410.2, value: 615.3, gain: 15.3, gainPercent: 2.5, currency: 'USD' },
      { symbol: 'AAPL', name: null, quantity: -3, averageCost: 190, price: null, value: null, gain: null, gainPercent: null, currency: 'USD' },
    ] });
    expect(requests()).toEqual([['GET', positions]]);
  });

  it('reads the last 25 orders', async () => {
    answers = {
      [orders]: json([{
        id: 'o-1', symbol: 'BRK.B', side: 'sell', qty: '10', type: 'limit', limit_price: '412.5', status: 'partially_filled',
        filled_qty: '4', filled_avg_price: '412.75', submitted_at: '2026-12-28T15:00:00Z',
      }, {
        id: 'o-2', symbol: 'AAPL', side: 'buy', qty: null, notional: '50', type: 'market', limit_price: null, status: 'accepted',
        filled_qty: '0', filled_avg_price: null, submitted_at: '2026-12-28T14:00:00Z',
      }]),
    };
    expect(await alpaca.listOrders(LIVE, 'acc-1')).toEqual([{
      id: 'o-1', symbol: 'BRK-B', side: 'sell', quantity: 10, type: 'limit', limitPrice: 412.5, status: 'partly filled',
      filledQuantity: 4, averagePrice: 412.75, submittedAt: '2026-12-28T15:00:00Z', canCancel: true,
    }, {
      id: 'o-2', symbol: 'AAPL', side: 'buy', quantity: null, type: 'market', limitPrice: null, status: 'open',
      filledQuantity: 0, averagePrice: null, submittedAt: '2026-12-28T14:00:00Z', canCancel: true,
    }]);
    expect(requests()).toEqual([['GET', orders]]);
  });

  it.each([
    ['new', 'open', true], ['pending_new', 'open', true], ['held', 'open', true], ['filled', 'filled', false], ['canceled', 'cancelled', false],
    ['rejected', 'rejected', false], ['expired', 'expired', false], ['pending_cancel', 'other', false], ['done_for_day', 'other', false], [undefined, 'other', false],
  ])('calls the status %s "%s"', async (status, ours, canCancel) => {
    answers = { [orders]: json([{ id: 'o-1', symbol: 'AAPL', status }]) };
    expect(await alpaca.listOrders(LIVE, 'acc-1')).toEqual([expect.objectContaining({ status: ours, canCancel })]);
  });

  it.each(['listPositions', 'listOrders'])('%s does not take another answer for an empty list', async (method) => {
    answers = { [positions]: json({ message: 'busy' }), [orders]: json({ message: 'busy' }) };
    expect(await failure(alpaca[method](LIVE, 'acc-1'))).toEqual(withCode('UNREACHABLE'));
  });
});

describe('preview and latestPrice', () => {
  beforeEach(() => vi.useFakeTimers({ now: Date.parse('2026-12-28T15:00:00Z'), toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  const asset = { id: 'a-1', class: 'us_equity', exchange: 'NYSE', symbol: 'BRK.B', name: 'Berkshire Hathaway Inc. Class B', status: 'active', tradable: true };
  const order = { ...LIMIT, symbol: 'BRK-B' };
  const MARKET = { ...order, type: 'market', limitPrice: null };
  const trade = (t, p = 412.34) => json({ symbol: 'BRK.B', trade: { t, x: 'V', p } });
  const FIVE_MINUTES_AGO = '2026-12-28T14:55:00.123456789Z';
  const OLDER = '2026-12-28T14:54:59.999999999Z';
  const ON_THURSDAY = '2026-12-24T17:59:58.123456789Z';
  const [ACCOUNT_URL, POSITIONS_URL, OPEN_ORDERS] = [`${LIVE_API}/v2/account`, `${LIVE_API}/v2/positions`, `${LIVE_API}/v2/orders?status=open&limit=500`];
  /** An account with this much cash and no open orders. */
  const cash = (amount, withoutLoan = amount) => ({
    [ACCOUNT_URL]: json({ ...ACCOUNT, cash: amount, non_marginable_buying_power: withoutLoan }), [OPEN_ORDERS]: json([]),
  });

  it('asks for the instrument and its price, and places nothing', async () => {
    answers = { ...cash('381'), [`${LIVE_API}/v2/assets/BRK.B`]: json(asset), [PRICE_OF('BRK.B')]: trade(FIVE_MINUTES_AGO) };
    expect(await alpaca.preview(LIVE, 'acc-1', order)).toEqual({
      instrument: { symbol: 'BRK-B', name: 'Berkshire Hathaway Inc. Class B', exchange: 'NYSE', currency: 'USD' },
      price: 412.34, fees: null, warnings: [], expiresAt: null, ref: {},
    });
    expect(requests()).toEqual([['GET', `${LIVE_API}/v2/assets/BRK.B`], ['GET', PRICE_OF('BRK.B')], ['GET', OPEN_ORDERS], ['GET', ACCOUNT_URL]]);
  });

  it('refuses what Alpaca does not trade', async () => {
    answers = { [`${PAPER_API}/v2/assets/BRK.B`]: json({ ...asset, tradable: false }), [PRICE_OF('BRK.B')]: trade(FIVE_MINUTES_AGO) };
    expect(await failure(alpaca.preview(PAPER, 'acc-1', order))).toEqual(withCode('NOT_TRADABLE', 'BRK-B cannot be traded at Alpaca.'));
    answers[`${PAPER_API}/v2/assets/BRK.B`] = json({ code: 40410000, message: 'asset not found for BRK.B' }, 404);
    expect(await failure(alpaca.preview(PAPER, 'acc-1', order))).toEqual(withCode('REFUSED', 'asset not found for BRK.B'));
  });

  it.each([
    ['a limit order in a real account', LIVE, order], ['a limit order in a practice account', PAPER, order], ['a market order in a practice account', PAPER, MARKET],
  ])('says how old the price is for %s', async (_name, ctx, typed) => {
    answers = { ...cash('5000'), [`${ctx.isPaper ? PAPER_API : LIVE_API}/v2/assets/BRK.B`]: json(asset), [PRICE_OF('BRK.B')]: trade(ON_THURSDAY) };
    expect(await alpaca.preview(ctx, 'acc-1', typed)).toMatchObject({
      price: 412.34, warnings: ['This price is from Dec 24, 2026, 12:59 PM in New York. The stock may cost more or less now.'],
    });
  });

  it('takes no market order in a real account at a price older than five minutes', async () => {
    answers = { ...cash('5000'), [`${LIVE_API}/v2/assets/BRK.B`]: json(asset), [PRICE_OF('BRK.B')]: trade(FIVE_MINUTES_AGO) };
    expect(await alpaca.preview(LIVE, 'acc-1', MARKET)).toMatchObject({ price: 412.34, warnings: [] });
    answers[PRICE_OF('BRK.B')] = trade(OLDER);
    expect(await failure(alpaca.preview(LIVE, 'acc-1', MARKET))).toEqual(withCode(
      'REFUSED', 'The last price for BRK-B is from Dec 28, 2026, 9:54 AM in New York. That is too old for a market order. Use a limit order.',
    ));
  });

  it('gives the price of the last trade, or null when there is none', async () => {
    answers = { [PRICE_OF('AAPL')]: trade(FIVE_MINUTES_AGO, 191.25) };
    expect(await alpaca.latestPrice(PAPER, 'acc-1', PREVIEW)).toBe(191.25);
    expect(await alpaca.latestPrice(LIVE, 'acc-1', PREVIEW)).toBe(191.25);
    answers = { [PRICE_OF('AAPL')]: json({ symbol: 'AAPL' }) };
    expect(await alpaca.latestPrice(PAPER, 'acc-1', PREVIEW)).toBeNull();
  });

  it('says that the latest price is too old for a real account when the last trade is older than five minutes', async () => {
    answers = { [PRICE_OF('AAPL')]: trade(OLDER, 191.25) };
    expect(await failure(alpaca.latestPrice(LIVE, 'acc-1', PREVIEW))).toEqual(withCode(
      'REFUSED', 'The last price for AAPL is from Dec 28, 2026, 9:54 AM in New York. That is too old for a market order. Use a limit order.',
    ));
    expect(await alpaca.latestPrice(PAPER, 'acc-1', PREVIEW)).toBe(191.25);
  });

  it('has no price when Alpaca names none, or not its time', async () => {
    answers = { ...cash('5000'), [`${LIVE_API}/v2/assets/BRK.B`]: json(asset) };
    for (const answer of [json({ symbol: 'BRK.B' }), trade(undefined), trade('soon'), trade(FIVE_MINUTES_AGO, null)]) {
      answers[PRICE_OF('BRK.B')] = answer;
      expect(await alpaca.preview(LIVE, 'acc-1', MARKET)).toMatchObject({ price: null, warnings: [] });
    }
  });

  describe('of an order that would borrow', () => {
    const SALE = { ...order, side: 'sell' };
    const TOO_MANY = 'This order sells more BRK-B than this account holds. This site sells no borrowed shares.';
    const NOT_ENOUGH = (amount) => `This order costs more than this account has in cash, which is ${amount}. This site sends no orders with borrowed money.`;
    const NOT_SAID = 'The broker did not say how much cash this account has, so this order cannot be sent.';
    const holding = (qty, available = qty, change = {}) => ({ symbol: 'BRK.B', qty, qty_available: available, current_price: '412.5', ...change });
    const preview = (typed, ctx = LIVE) => alpaca.preview(ctx, 'acc-1', typed);
    const check = (typed, price = 412.34) => alpaca.checkFunds(LIVE, 'acc-1', typed, { ...PREVIEW, price });
    beforeEach(() => { answers = { [`${LIVE_API}/v2/assets/BRK.B`]: json(asset), [PRICE_OF('BRK.B')]: trade(FIVE_MINUTES_AGO) }; });

    it('takes a sale of what a real account holds, and refuses more', async () => {
      answers[POSITIONS_URL] = json([holding('50', '50', { symbol: 'AAPL' }), holding('2')]);
      expect(await preview(SALE)).toMatchObject({ price: 412.34 });
      expect(await failure(preview({ ...SALE, quantity: 3 }))).toEqual(withCode('REFUSED', TOO_MANY));
      for (const positions of [[], [holding('50', '50', { symbol: 'AAPL' })], [holding('-2')]]) {
        answers[POSITIONS_URL] = json(positions);
        expect(await failure(preview(SALE))).toEqual(withCode('REFUSED', TOO_MANY));
      }
    });

    it('refuses a purchase that costs more than the cash of a real account, whatever its buying power', async () => {
      Object.assign(answers, cash('380.99'));
      expect(await failure(preview(order))).toEqual(withCode('REFUSED', NOT_ENOUGH('$380.99'))); // 2 at $190.50
    });

    // 2 at $412.34, which is $824.68, and 2% of it.
    const MAY_COST_MORE = 'This order may cost more than this account has in cash, which is $841.17. A market order can cost more than the last price, so this site counts 2% more for it. This site sends no orders with borrowed money.';

    it('takes a market purchase that the cash also covers at 2% above the last price', async () => {
      Object.assign(answers, cash('841.18'));
      expect(await preview(MARKET)).toMatchObject({ price: 412.34 });
      Object.assign(answers, cash('841.17'));
      expect(await failure(preview(MARKET))).toEqual(withCode('REFUSED', MAY_COST_MORE));
    });

    it('goes by the smaller of the shares held and those that are free, and needs both', async () => {
      for (const [held, free] of [['-10', '10'], ['10', '-10'], ['1', '2'], ['2', '1']]) {
        answers[POSITIONS_URL] = json([holding(held, free)]);
        expect(await failure(preview(SALE))).toEqual(withCode('REFUSED', expect.stringMatching(/^This order sells more BRK-B than this account holds/)));
      }
      for (const [held, free] of [[null, '10'], ['10', null], ['', '10']]) {
        answers[POSITIONS_URL] = json([holding(held, free)]);
        expect(await failure(preview(SALE))).toEqual(withCode('REFUSED', 'The broker did not say how much BRK-B this account holds, so this order cannot be sent.'));
      }
    });

    it('refuses when the holdings or the cash are not known', async () => {
      Object.assign(answers, { [POSITIONS_URL]: json([holding('2', null)]) });
      for (const amounts of [cash(null), cash('5000', null), cash(null, '5000'), cash('n/a', '5000')]) {
        Object.assign(answers, amounts);
        expect(await failure(preview(order))).toEqual(withCode('REFUSED', NOT_SAID));
      }
      expect(await failure(preview(SALE))).toEqual(withCode('REFUSED', 'The broker did not say how much BRK-B this account holds, so this order cannot be sent.'));
      Object.assign(answers, { [ACCOUNT_URL]: timeout, [POSITIONS_URL]: json({}, 503) });
      for (const typed of [order, SALE]) expect(await failure(preview(typed))).toEqual(withCode('UNREACHABLE'));
    });

    it('is asked about once more before it goes out', async () => {
      answers = { ...cash('841.17'), [POSITIONS_URL]: json([holding('2')]) };
      await check(order, 412.34); // 2 at $190.50
      await check(MARKET, 412.33);
      await check(SALE, 412.34);
      expect(await failure(check(MARKET, 412.34))).toEqual(withCode('REFUSED', MAY_COST_MORE));
      answers[POSITIONS_URL] = json([]);
      expect(await failure(check(SALE, 412.34))).toEqual(withCode('REFUSED', TOO_MANY));
      const purchase = [OPEN_ORDERS, ACCOUNT_URL]; // in this order, so that one that is filled in between is counted twice and not left out
      expect(requests().map(([, url]) => url)).toEqual([...purchase, ...purchase, POSITIONS_URL, ...purchase, POSITIONS_URL]);
    });

    it('gives the price of the shares in a sale, when Alpaca has one', async () => {
      answers = { ...cash('5000'), [POSITIONS_URL]: json([holding('2')]) };
      expect(await check(SALE)).toBe(412.5);
      answers[POSITIONS_URL] = json([holding('2', '2', { current_price: null })]);
      expect(await check(SALE)).toBeNull();
      expect(await check(order)).toBeNull();
    });

    describe('next to orders that are still open', () => {
      const AFTER_SALES = 'This order sells more BRK-B than this account holds after the sales that are still open. This site sells no borrowed shares.';
      const LEFT = (amount) => `This order costs more than this account has in cash, which is ${amount} after the purchases that are still open. This site sends no orders with borrowed money.`;
      const NOT_KNOWN = 'Another purchase is still open at Alpaca, and its cost is not known yet. Nothing was sent. Please review the order again when it has filled.';
      const open = (change) => ({
        id: 'o-1', symbol: 'AAPL', asset_class: 'us_equity', side: 'buy', type: 'limit', qty: '10', notional: null, limit_price: '100', filled_qty: '0', filled_avg_price: null,
        status: 'new', ...change,
      });
      const have = (amount, ...orders) => { answers = { ...cash(amount), [OPEN_ORDERS]: json(orders) }; };

      it.each([
        ['ten shares in a sale of ten', '10', '0', 0], ['a sale of ten of which four are filled', '16', '10', 10], ['a sale of another stock', '10', '10', 10],
      ])('sells what is left beside %s', async (_name, held, available, left) => {
        answers = { [POSITIONS_URL]: json([holding('50', '0', { symbol: 'AAPL' }), holding(held, available)]) };
        if (left) await check({ ...SALE, quantity: left });
        expect(await failure(check({ ...SALE, quantity: left + 1 }))).toEqual(withCode('REFUSED', held === available ? TOO_MANY : AFTER_SALES));
      });

      // The order is 2 at $190.50.
      it.each([
        ['a purchase of ten at $100', 1000, [open()]], ['one of which four are filled', 600, [open({ filled_qty: '4', filled_avg_price: '99', status: 'partially_filled' })]],
        ['two of them', 1250, [open(), open({ symbol: 'BRK.B', qty: '5', limit_price: '50' })]], ['a stop order with a limit', 1000, [open({ type: 'stop_limit', stop_price: '98' })]],
        ['one for an amount', 50, [open({ type: 'market', qty: null, notional: '50', limit_price: null })]],
        ['one for an amount of which $20 is filled', 30, [open({ type: 'market', qty: null, notional: '50', limit_price: null, filled_qty: '0.1', filled_avg_price: '200' })]],
        ['a coin', 25, [open({ symbol: 'BTC/USD', asset_class: 'crypto', qty: '0.0005', limit_price: '50000' })]],
        ['a sale, which frees no cash before it is filled', 0, [open({ side: 'sell' })]],
      ])('buys with what is left beside %s', async (_name, cost, orders) => {
        have(String(381 + cost), ...orders);
        await check(order);
        have(String(380.99 + cost), ...orders);
        expect(await failure(check(order))).toEqual(withCode('REFUSED', cost ? LEFT('$380.99') : NOT_ENOUGH('$380.99')));
      });

      it.each([
        ['a market order', { type: 'market', limit_price: null }], ['a stop order', { type: 'stop', stop_price: '105', limit_price: null }], ['a limit of 0', { limit_price: '0' }],
        ['a limit that is no number', { limit_price: 'n/a' }], ['no number of shares', { qty: null }], ['nothing about what is filled', { filled_qty: null }],
        ['an amount that is partly filled at no known price', { qty: null, notional: '50', limit_price: null, filled_qty: '0.1' }],
        ['an option, which costs a hundred times its price', { symbol: 'AAPL270115C00200000', asset_class: 'us_option', qty: '1', limit_price: '2.5' }],
        ['an order of several parts', { symbol: '', asset_class: '', side: '', qty: '1', limit_price: '0.6' }],
      ])('buys nothing beside a purchase whose cost is not known: %s', async (_name, change) => {
        have('100000', open(change));
        expect(await failure(check(order))).toEqual(withCode('REFUSED', NOT_KNOWN));
      });

      it('counts with the smaller of the cash and what Alpaca lets an account spend without a loan', async () => {
        for (const amounts of [cash('381', '9000'), cash('9000', '381')]) {
          Object.assign(answers, amounts);
          await check(order);
        }
        for (const amounts of [cash('380.99', '9000'), cash('9000', '380.99')]) {
          Object.assign(answers, amounts);
          expect(await failure(check(order))).toEqual(withCode('REFUSED', NOT_ENOUGH('$380.99')));
        }
      });

      it.each([
        ['has taken off what Alpaca lets the account spend without a loan', '400', 400], ['has not taken off there', '1000', 400], ['has taken off there, beside money that is not settled', '300', 300],
      ])('takes an open purchase off once, which Alpaca %s', async (_name, withoutLoan, left) => {
        answers = { ...cash('1000', withoutLoan), [OPEN_ORDERS]: json([open({ qty: '6' })]) }; // $600
        await check({ ...order, quantity: 1, limitPrice: left });
        expect(await failure(check({ ...order, quantity: 1, limitPrice: left + 0.01 }))).toEqual(withCode('REFUSED', LEFT(`$${left}.00`)));
      });

      it.each([
        ['is not there in time', timeout, 'UNREACHABLE'], ['is a 503', json({}, 503), 'UNREACHABLE'], ['is a 429', json({}, 429), 'RATE_LIMITED'], ['has another shape', json({ orders: [] }), 'UNREACHABLE'],
      ])('buys nothing when the list of open orders %s', async (_name, answer, code) => {
        answers = { ...cash('5000'), [OPEN_ORDERS]: answer };
        expect(await failure(check(order))).toEqual(withCode(code));
      });
    });

    it('leaves a practice account as it was', async () => {
      answers[`${PAPER_API}/v2/assets/BRK.B`] = json(asset);
      for (const typed of [order, SALE]) expect(await preview(typed, PAPER)).toMatchObject({ price: 412.34 });
      expect(requests().map(([, url]) => url)).not.toContain(`${PAPER_API}/v2/account`);
    });
  });
});

describe('place', () => {
  const url = `${PAPER_API}/v2/orders`;
  const place = (order = LIMIT, ctx = PAPER) => alpaca.place(ctx, 'acc-1', order, PREVIEW, ORDER_ID);

  it('sends a limit order for the day, under the ID of this site', async () => {
    answers = { [`${LIVE_API}/v2/orders`]: json({ id: 'o-1', status: 'accepted' }) };
    expect(await place({ ...LIMIT, symbol: 'BRK-B' }, LIVE)).toEqual({ status: 'sent', brokerOrderId: 'o-1', url: null });
    expect(requests()).toEqual([['POST', `${LIVE_API}/v2/orders`, {
      symbol: 'BRK.B', side: 'buy', qty: '2', type: 'limit', limit_price: '190.5', time_in_force: 'day', extended_hours: false, client_order_id: ORDER_ID,
    }]]);
  });

  it('sends a market order without a limit price', async () => {
    answers = { [url]: json({ id: 'o-1' }) };
    await place({ ...LIMIT, side: 'sell', type: 'market', limitPrice: null });
    expect(requests()).toEqual([['POST', url, {
      symbol: 'AAPL', side: 'sell', qty: '2', type: 'market', time_in_force: 'day', extended_hours: false, client_order_id: ORDER_ID,
    }]]);
  });

  // Alpaca does not read 1e-7.
  it.each([[1e-7, '0.0000001'], [0.5, '0.5'], [10, '10'], [1500000, '1500000'], [1.234567891, '1.234567891']])('writes a quantity of %d as %s', async (quantity, sent) => {
    answers = { [url]: json({ id: 'o-1' }) };
    await place({ ...LIMIT, quantity });
    expect(requests()[0][2].qty).toBe(sent);
  });

  it.each([
    [403, { code: 40310000, message: 'insufficient buying power' }, 'REFUSED', 'insufficient buying power'],
    [422, { message: `order ${ORDER_ID} is not valid` }, 'REFUSED', 'order is not valid'],
    [422, { message: `bad key ${CREDENTIALS.secretKey}` }, 'REFUSED', 'bad key'],
    [400, {}, 'REFUSED', 'The broker refused this and gave no reason.'],
    [401, { message: 'unauthorized.' }, 'SIGN_IN_AGAIN', undefined],
    [429, { message: 'rate limit exceeded' }, 'RATE_LIMITED', undefined],
  ])('is refused after a %i', async (status, body, code, message) => {
    answers = { [url]: json(body, status) };
    expect(await failure(place())).toEqual(withCode(code, message));
  });

  // The ID of an order is new, so Alpaca can only know it from this very request, when something on the way sent it twice.
  it.each(['client_order_id must be unique', `client_order_id=${ORDER_ID} already exists`])('is not known when Alpaca says "%s"', async (message) => {
    answers = { [url]: json({ code: 40010001, message }, 422) };
    expect(await failure(place())).toEqual(withCode(
      'UNKNOWN_OUTCOME', "The broker did not confirm this order. It may have been placed, so check the broker's own app.",
    ));
  });

  it('is refused after a 4xx that is not JSON', async () => {
    answers = { [url]: () => new Response('<html>Forbidden</html>', { status: 403 }) };
    expect(await failure(place())).toEqual(withCode('REFUSED', 'The broker refused this and gave no reason.'));
  });

  it.each([
    ['no answer in time', timeout], ['a lost connection', lost],
    ['a 500 with a message', json({ message: 'internal server error' }, 500)], ['a 504 page', () => new Response('<html>Gateway timeout</html>', { status: 504 })],
    ['a success that is cut off', () => new Response('{"id":"o1","sta')], ['a success without a body', () => new Response('')],
    ['a success with nothing in it', json(null)], ['a success without an order ID', json({ status: 'accepted' })], ['a 204', () => new Response(null, { status: 204 })],
  ])('is not known after %s, and is not sent a second time', async (_name, answer) => {
    answers = { [url]: answer };
    expect(await failure(place())).toEqual(withCode('UNKNOWN_OUTCOME'));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('reading when Alpaca fails', () => {
  const url = `${PAPER_API}/v2/account`;

  it.each([
    ['no answer in time', timeout, 'UNREACHABLE'], ['a lost connection', lost, 'UNREACHABLE'], ['a 500', json({}, 500), 'UNREACHABLE'],
    ['a 200 that is not JSON', () => new Response('<html>'), 'UNREACHABLE'], ['a 200 with nothing in it', json(null), 'UNREACHABLE'],
    ['a 401', json({ message: 'unauthorized.' }, 401), 'SIGN_IN_AGAIN'], ['a 403', json({ message: 'forbidden.' }, 403), 'REFUSED'], ['a 429', json({}, 429), 'RATE_LIMITED'],
  ])('is told after %s', async (_name, answer, code) => {
    answers = { [url]: answer };
    expect(await failure(alpaca.listAccounts(PAPER))).toEqual(withCode(code));
  });
});

describe('cancel', () => {
  const url = `${PAPER_API}/v2/orders/${ORDER_ID}`;

  it('cancels one order', async () => {
    answers = { [url]: () => new Response(null, { status: 204 }) };
    expect(await alpaca.cancel(PAPER, 'acc-1', ORDER_ID)).toBeUndefined();
    expect(requests()).toEqual([['DELETE', url]]);
  });

  it('passes on why not', async () => {
    answers = { [url]: json({ message: 'order is not cancelable' }, 422) };
    expect(await failure(alpaca.cancel(PAPER, 'acc-1', ORDER_ID))).toEqual(withCode('REFUSED', 'order is not cancelable'));
    answers = { [url]: timeout };
    expect(await failure(alpaca.cancel(PAPER, 'acc-1', ORDER_ID))).toEqual(withCode('UNREACHABLE'));
  });

  // The address of all orders is the one of an order without its ID, and a dot is an ID that goes away.
  it.each(['.', '..', '', '../positions', '%2e', 'a/b', 'a?b', undefined])('asks nothing for the order ID %j', async (id) => {
    expect(await failure(alpaca.cancel(PAPER, 'acc-1', id))).toEqual(withCode('NOT_FOUND'));
    expect(fetch).not.toHaveBeenCalled();
  });
});
