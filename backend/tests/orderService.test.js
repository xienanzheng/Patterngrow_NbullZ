import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveConnection } from '../brokers/connections.js';
import { BrokerError } from '../brokers/errors.js';
import { adapters } from '../brokers/index.js';
import { DELAYED_PRICE, oldPriceWarning } from '../brokers/orderRules.js';
import { answerOrder, confirmOrder, declineOrder, getOrder, listSiteOrders, previewOrder, spentLastDay } from '../brokers/orderService.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { brokerTables, namesOneUser } from './brokerTables.js';

const USER = { id: 'user-1' };
const NOW = Date.parse('2026-12-28T15:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = (offset) => new Date(NOW + offset).toISOString();
const fromDatabase = (offset) => at(offset).replace('Z', '+00:00');
const UUID = /^[0-9a-f-]{36}$/;
const withCode = (code, message) => expect.objectContaining(message ? { code, message } : { code });
const UNKNOWN = "The broker did not confirm this order. It may have been placed, so check the broker's own app.";
const REVIEW_AGAIN = 'Please review the order again.';
const CLOSED = 'The US market is closed, so a market order would wait and fill at a price nobody knows yet. Use a limit order.';
const TOO_LONG = `This took too long, so nothing was sent. ${REVIEW_AGAIN}`;
const NO_CASH = 'With the cash in this account you can buy at most 1 share of AAPL.';
const NOT_REACHED = `The broker could not be reached, so nothing was sent. ${REVIEW_AGAIN}`;
const FAILED = `Something went wrong on the server, so nothing was sent. ${REVIEW_AGAIN}`;
const ANOTHER = 'Another order at this account went out less than three minutes ago, so nothing was sent. Please wait a moment and review the order again.';
const WAITS = 'The US market is closed. This order waits at your broker and can trade on the next trading day.';

const LIMIT = { broker: 'fake', accountId: 'acc-1', symbol: 'AAPL', side: 'buy', quantity: '2', type: 'limit', limitPrice: '99.5' };
const MARKET = { ...LIMIT, type: 'market', limitPrice: null };
const account = (change = {}) => ({
  id: 'acc-1', name: 'My account', institution: 'Fake', lastDigits: '1234', currency: 'USD', totalValue: 5000, cash: 1000, buyingPower: 1000,
  isPaper: false, canTrade: true, reason: null, ...change,
});
const preview = (change = {}) => ({
  instrument: { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', currency: 'USD' },
  price: 100, fees: 1, warnings: ['The market is closed.'], expiresAt: null, ref: { quoteId: 'test-ref' }, ...change,
});

let db;
let fake; // the broker, a real account by default

const stored = () => db.rows.broker_orders;
const connect = (isPaper = false, userId = USER.id) => saveConnection(userId, 'fake', { credentials: { token: 'test-value' }, isPaper, label: null });
const usePaper = async () => {
  await connect(true);
  fake.listAccounts.mockResolvedValue([account({ isPaper: true })]);
};
const changeOrders = (change) => stored().forEach((row) => Object.assign(row, change));
/** Another order like the first one in the table, confirmed `seconds` before NOW and changed last at the same time. */
const addOrder = (status, seconds, change) => stored().push({
  ...stored()[0], id: 'another', status, confirmed_at: at(-1000 * seconds), updated_at: at(-1000 * seconds), ...change,
});
const setTime = (time) => vi.setSystemTime(Date.parse(time));

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  vi.stubEnv('BROKER_OWNER_IDS', 'user-1,user-2');
  vi.stubEnv('LIVE_ORDERS', 'on');
  vi.stubEnv('ORDER_MAX_USD', '');
  vi.stubEnv('ORDER_DAILY_MAX_USD', '');
  db = brokerTables();
  vi.spyOn(supabaseAdmin, 'from').mockImplementation(db.from);
  for (const method of ['warn', 'error']) vi.spyOn(console, method).mockImplementation(() => {});
  fake = {
    id: 'fake',
    name: 'Fake',
    listAccounts: vi.fn(async () => [account({ id: 'acc-0' }), account()]),
    preview: vi.fn(async () => preview()),
    latestPrice: vi.fn(async () => 100),
    checkFunds: vi.fn(async () => {}),
    place: vi.fn(async () => ({ status: 'sent', brokerOrderId: 'b-1', url: null })),
    answer: vi.fn(async () => ({ status: 'sent', brokerOrderId: 'b-2', url: null })),
  };
  adapters.push(fake);
  await connect();
});
afterEach(() => {
  adapters.pop();
  expect(db.calls.filter((call) => !namesOneUser(call))).toEqual([]);
  expect(JSON.stringify([console.warn.mock.calls, console.error.mock.calls])).not.toMatch(/test-value|test-ref/);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('previewOrder', () => {
  it('stores what the broker says about the order, and places nothing', async () => {
    const order = await previewOrder(USER, LIMIT);
    expect(order).toEqual({
      id: expect.stringMatching(UUID), broker: 'fake', accountId: 'acc-1', accountName: 'My account', isPaper: false, symbol: 'AAPL',
      instrument: { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', currency: 'USD' }, side: 'buy', quantity: 2, type: 'limit', limitPrice: 99.5,
      price: 100, value: 199, fees: 1, warnings: ['The market is closed.'], status: 'previewed', message: null, questionId: null, brokerOrderId: null, url: null,
      expiresAt: at(5 * MINUTE), secondsLeft: 300, confirmedAt: null,
    });
    expect(fake.preview).toHaveBeenCalledExactlyOnceWith(
      { credentials: { token: 'test-value' }, isPaper: false, save: expect.any(Function) },
      'acc-1',
      { symbol: 'AAPL', side: 'buy', quantity: 2, type: 'limit', limitPrice: 99.5 },
    );
    expect(fake.place).not.toHaveBeenCalled();
    expect(stored()).toEqual([expect.objectContaining({ id: order.id, user_id: 'user-1', status: 'previewed', value: 199, sealed_ref: expect.stringMatching(/^v1\./) })]);
    expect(JSON.stringify(stored())).not.toContain('test-ref');
  });

  it('values a market order at the price', async () => {
    expect(await previewOrder(USER, MARKET)).toMatchObject({ type: 'market', limitPrice: null, value: 200 });
  });

  it.each([[2 * MINUTE, 2 * MINUTE], [20 * MINUTE, 5 * MINUTE]])('lives until the quote of the broker ends, and at most five minutes (%i ms)', async (quote, life) => {
    fake.preview.mockResolvedValue(preview({ expiresAt: at(quote) }));
    expect((await previewOrder(USER, LIMIT)).expiresAt).toBe(at(life));
  });

  it.each([
    [0, 300], [1, 299], [1000, 299], [299_000, 1], [299_001, 0], [5 * MINUTE, 0], [HOUR, 0],
  ])('says after %i ms that %i whole seconds are left', async (passed, secondsLeft) => {
    const { id } = await previewOrder(USER, LIMIT);
    vi.setSystemTime(NOW + passed);
    expect(await getOrder(USER, id)).toMatchObject({ status: 'previewed', secondsLeft });
  });

  it.each(['sending', 'sent', 'waiting', 'question', 'drafted', 'refused', 'unknown'])('has no seconds left once it is %s', async (status) => {
    const { id } = await previewOrder(USER, LIMIT);
    changeOrders({ status, confirmed_at: at(0), updated_at: at(0) });
    expect(await getOrder(USER, id)).toMatchObject({ status, secondsLeft: null, expiresAt: fromDatabase(5 * MINUTE) });
  });

  it.each([{ symbol: 'RY.TO' }, { symbol: 'BTC-USD' }, { quantity: '0' }, { quantity: '1e3' }, { limitPrice: '' }, { limitPrice: '99.123' }])('refuses %j before the broker is asked', async (change) => {
    await expect(previewOrder(USER, { ...LIMIT, ...change })).rejects.toThrow(withCode('BAD_REQUEST'));
    expect(fake.listAccounts).not.toHaveBeenCalled();
    expect(stored()).toEqual([]);
  });

  it.each([[true, true], [true, false], [false, true], [false, false], [undefined, true]])(
    'takes fractions of a share when the account says it is paper (%j), whatever the connection says (%j)', async (isPaper, connection) => {
      await connect(connection);
      fake.listAccounts.mockResolvedValue([account({ isPaper })]);
      const previewed = previewOrder(USER, { ...LIMIT, quantity: '1.5' });
      if (isPaper) {
        expect(await previewed).toMatchObject({ isPaper: true, quantity: 1.5, value: 149.25 });
      } else {
        await expect(previewed).rejects.toThrow(withCode('BAD_REQUEST', 'Enter a whole number of shares. Only practice accounts take parts of a share.'));
        expect(fake.preview).not.toHaveBeenCalled();
      }
    },
  );

  // New York is five hours behind UTC in December and four in the middle of March, when Europe has not changed its clocks yet.
  it.each([
    ['2026-12-28T14:29:59Z', false], ['2026-12-28T14:30:00Z', true], ['2026-12-28T20:59:59Z', true], ['2026-12-28T21:00:00Z', false],
    ['2026-12-26T15:00:00Z', false], ['2026-12-25T15:00:00Z', false], ['2026-12-24T17:59:59Z', true], ['2026-12-24T18:00:00Z', false],
    ['2026-03-10T13:29:59Z', false], ['2026-03-10T13:30:00Z', true], ['2026-03-10T19:59:59Z', true], ['2026-03-10T20:00:00Z', false],
  ])('takes a market order on a real account at %s: %j', async (time, isOpen) => {
    setTime(time);
    if (isOpen) {
      expect(await previewOrder(USER, MARKET)).toMatchObject({ status: 'previewed' });
    } else {
      await expect(previewOrder(USER, MARKET)).rejects.toThrow(withCode('REFUSED', CLOSED));
      expect(fake.preview).not.toHaveBeenCalled();
    }
  });

  it('takes a limit order on a real account, and any order on a practice account, while the market is closed', async () => {
    setTime('2026-12-26T15:00:00Z');
    expect(await previewOrder(USER, LIMIT)).toMatchObject({ isPaper: false, status: 'previewed' });
    await usePaper();
    const { id } = await previewOrder(USER, MARKET);
    expect(await confirmOrder(USER, id)).toMatchObject({ isPaper: true, status: 'sent' });
  });

  it.each([
    ['2026-12-28T14:29:59Z', true], ['2026-12-28T14:30:00Z', false], ['2026-12-28T20:59:59Z', false], ['2026-12-28T21:00:00Z', true], ['2026-12-26T15:00:00Z', true],
  ])('says at %s that the order waits for the market, with real and with practice money: %j', async (time, isClosed) => {
    setTime(time);
    const warnings = ['The market is closed.', ...(isClosed ? [WAITS] : [])];
    expect((await previewOrder(USER, LIMIT)).warnings).toEqual(warnings);
    await usePaper();
    expect((await previewOrder(USER, LIMIT)).warnings).toEqual(warnings);
    expect((await previewOrder(USER, MARKET)).warnings).toEqual(warnings);
  });

  it('does not say so of a draft at Interactive Brokers, which waits for the reader', async () => {
    setTime('2026-12-26T15:00:00Z');
    const ibkr = adapters.find(({ id }) => id === 'ibkr');
    vi.spyOn(ibkr, 'listAccounts').mockResolvedValue([account()]);
    vi.spyOn(ibkr, 'preview').mockResolvedValue(preview());
    await saveConnection(USER.id, 'ibkr', { credentials: { accessToken: 'test-value', expiresAt: NOW + 72 * HOUR }, isPaper: false });
    expect((await previewOrder(USER, { ...LIMIT, broker: 'ibkr' })).warnings).toEqual(['The market is closed.']);
  });

  it('counts a sale at the market price when its limit is lower', async () => {
    fake.preview.mockResolvedValue(preview({ price: 10 }));
    const sale = { ...LIMIT, side: 'sell', limitPrice: '9' };
    await expect(previewOrder(USER, { ...sale, quantity: '111' }))
      .rejects.toThrow(withCode('REFUSED', 'This order is worth $1,110.00. One real order can be at most $1,000.00 on this site.'));
    const { id, value } = await previewOrder(USER, { ...sale, quantity: '100' });
    expect(value).toBe(1000);
    vi.stubEnv('ORDER_MAX_USD', '950');
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'refused', message: 'This order is worth $1,000.00. One real order can be at most $950.00 on this site.' });
  });

  it('says with a limit that is far off how old the price is', async () => {
    const old = oldPriceWarning('Dec 24, 2026, 12:59 PM');
    fake.preview.mockResolvedValue(preview({ price: 90, warnings: [old] }));
    await expect(previewOrder(USER, LIMIT)).rejects.toThrow(withCode('REFUSED', `Your limit of $99.50 is more than 10% above the last price of $90.00. ${old}`));
    fake.preview.mockResolvedValue(preview({ price: 90, warnings: [] }));
    await expect(previewOrder(USER, LIMIT)).rejects.toThrow(withCode('REFUSED', 'Your limit of $99.50 is more than 10% above the last price of $90.00.'));
  });

  it('says nothing else with a limit that is far off, because the rest is about an order that is not made', async () => {
    const old = oldPriceWarning('Dec 24, 2026, 12:59 PM');
    const warnings = [
      'Fees are not included. moomoo gives them after the order.', old, DELAYED_PRICE,
      'SnapTrade last read this account at 9:00 AM New York time. Newer trades are not counted.', 'After this order, this account would have about $1,199.75 in cash.',
    ];
    fake.preview.mockResolvedValue(preview({ price: 90, warnings }));
    await expect(previewOrder(USER, LIMIT)).rejects.toThrow(withCode(
      'REFUSED', `Your limit of $99.50 is more than 10% above the last price of $90.00. ${old} ${DELAYED_PRICE}`,
    ));
  });

  it.each([
    ['a broker this site does not know', { broker: 'other' }], ['no broker', { broker: undefined }],
    ['an account that is not there', { accountId: 'acc-9' }], ['no account', { accountId: undefined }],
  ])('answers 404 to %s', async (_name, change) => {
    await expect(previewOrder(USER, { ...LIMIT, ...change })).rejects.toThrow(withCode('NOT_FOUND'));
    expect(fake.preview).not.toHaveBeenCalled();
  });

  it('answers 404 without a connection, also when another user has one', async () => {
    await expect(previewOrder({ id: 'user-2' }, LIMIT)).rejects.toThrow(withCode('NOT_FOUND', 'Fake is not connected.'));
    expect(fake.listAccounts).not.toHaveBeenCalled();
  });

  it('gives the reason when the account cannot trade', async () => {
    fake.listAccounts.mockResolvedValue([account({ canTrade: false, reason: 'This account is read only.' })]);
    await expect(previewOrder(USER, LIMIT)).rejects.toThrow(withCode('NOT_TRADABLE', 'This account is read only.'));
    expect(fake.preview).not.toHaveBeenCalled();
  });

  it.each([
    ['another instrument', { instrument: { symbol: 'APLE', name: 'Apple Hospitality', exchange: 'NYSE', currency: 'USD' } }, 'NOT_TRADABLE'],
    ['another currency', { instrument: { symbol: 'AAPL', name: 'Apple', exchange: 'TSX', currency: 'CAD' } }, 'NOT_TRADABLE'],
    ['no price', { price: null }, 'NOT_TRADABLE'],
    ['a price far below the limit', { price: 90 }, 'REFUSED'],
  ])('stores nothing when the broker answers with %s', async (_name, change, code) => {
    fake.preview.mockResolvedValue(preview(change));
    await expect(previewOrder(USER, LIMIT)).rejects.toThrow(withCode(code));
    expect(stored()).toEqual([]);
  });

  it.each([
    ['the user is not listed', { BROKER_OWNER_IDS: 'user-2' }, 'Your sign-in can only use practice accounts on this site.'],
    ['real orders are off', { LIVE_ORDERS: 'off' }, 'Real orders are switched off on this site.'],
    ['the order is too large', { ORDER_MAX_USD: '198.99' }, 'This order is worth $199.00. One real order can be at most $198.99 on this site.'],
    ['the day is too large', { ORDER_DAILY_MAX_USD: '198.99' }, 'With this order, your real orders of the last 24 hours would be worth $199.00. They can be at most $198.99 on this site.'],
  ])('refuses a real order when %s', async (_name, settings, message) => {
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
    await expect(previewOrder(USER, LIMIT)).rejects.toThrow(withCode('REFUSED', message));
    expect(stored()).toEqual([]);
  });

  it('needs none of this for practice money', async () => {
    await usePaper();
    vi.stubEnv('BROKER_OWNER_IDS', '');
    vi.stubEnv('LIVE_ORDERS', '');
    vi.stubEnv('ORDER_MAX_USD', '1');
    expect(await previewOrder(USER, LIMIT)).toMatchObject({ isPaper: true, status: 'previewed' });
  });

  it('treats an account that does not say what it is as real', async () => {
    await usePaper();
    vi.stubEnv('LIVE_ORDERS', '');
    fake.listAccounts.mockResolvedValue([account({ isPaper: undefined })]);
    await expect(previewOrder(USER, LIMIT)).rejects.toThrow(withCode('REFUSED', 'Real orders are switched off on this site.'));
    vi.stubEnv('LIVE_ORDERS', 'on');
    vi.stubEnv('BROKER_OWNER_IDS', '');
    await expect(previewOrder(USER, LIMIT)).rejects.toThrow(withCode('REFUSED', 'Your sign-in can only use practice accounts on this site.'));
  });

  it.each(['PGRST205', '42P01'])('says that it is not set up before the SQL has been run (%s)', async (code) => {
    await usePaper();
    db.fail = ({ table }) => (table === 'broker_orders' ? { code, message: 'no table' } : null);
    await expect(previewOrder(USER, LIMIT)).rejects.toThrow(withCode('NOT_SET_UP'));
    await expect(listSiteOrders(USER)).rejects.toThrow(withCode('NOT_SET_UP'));
  });

  describe('and the rows it leaves behind', () => {
    const rows = (count, change) => Array.from({ length: count }, (_, i) => ({ ...stored()[0], id: `old-${i}`, status: 'sent', created_at: at(-HOUR), ...change }));

    it('removes the previews of this user that ended more than ten minutes ago, and nothing else', async () => {
      await previewOrder(USER, LIMIT);
      const row = (id, change) => rows(1, { id, status: 'previewed', expires_at: at(-10 * MINUTE - 1), ...change })[0];
      db.rows.broker_orders = [
        row('over'), row('just over', { expires_at: at(-10 * MINUTE) }), row('open', { expires_at: at(MINUTE) }), row('of another user', { user_id: 'user-2' }),
        ...['sending', 'sent', 'waiting', 'question', 'drafted', 'refused', 'unknown'].map((status) => row(status, { status })),
      ];
      const { id } = await previewOrder(USER, LIMIT);
      expect(stored().map((one) => one.id)).toEqual([
        'just over', 'open', 'of another user', 'sending', 'sent', 'waiting', 'question', 'drafted', 'refused', 'unknown', id,
      ]);
    });

    it('goes on when they cannot be removed, and logs that', async () => {
      db.fail = ({ table, action }) => (table === 'broker_orders' && action === 'delete' ? { code: 'XX000', message: 'database busy' } : null);
      expect(await previewOrder(USER, LIMIT)).toMatchObject({ status: 'previewed' });
      expect(console.warn.mock.calls).toEqual([['Old previews could not be removed:', 'database busy']]);
    });

    it('takes at most 300 in 24 hours, practice orders too, and does not ask the broker for one more', async () => {
      await usePaper();
      await previewOrder(USER, LIMIT);
      db.rows.broker_orders = [...rows(298, { created_at: at(-24 * HOUR) }), ...rows(5, { created_at: at(-24 * HOUR - 1) }), ...rows(5, { user_id: 'user-2' }), ...rows(1, { status: 'refused' })];
      expect(await previewOrder(USER, LIMIT)).toMatchObject({ status: 'previewed' }); // the 300th
      fake.preview.mockClear();
      await expect(previewOrder(USER, LIMIT)).rejects.toThrow(withCode('RATE_LIMITED',
        'This site takes at most 300 orders and previews from you in 24 hours. Please try again later.'));
      expect(fake.preview).not.toHaveBeenCalled();
      vi.setSystemTime(NOW + 1);
      expect(await previewOrder(USER, LIMIT)).toMatchObject({ status: 'previewed' });
    });

    it('stores nothing when they cannot be counted', async () => {
      db.fail = ({ head }) => (head ? { code: 'XX000', message: 'database busy' } : null);
      await expect(previewOrder(USER, LIMIT)).rejects.toThrow();
      expect(stored()).toEqual([]);
    });
  });

  it('works without an encryption key when there is nothing to seal', async () => {
    db.rows.broker_connections = [{ id: 'row-1', user_id: 'user-1', broker: 'fake', is_paper: true, key_id: 'k', secret_key: 's' }];
    fake.listAccounts.mockResolvedValue([account({ isPaper: true })]);
    vi.stubEnv('BROKER_ENCRYPTION_KEY', '');
    await expect(previewOrder(USER, LIMIT)).rejects.toThrow(withCode('NOT_SET_UP'));
    fake.preview.mockResolvedValue(preview({ ref: {} }));
    const { id } = await previewOrder(USER, LIMIT);
    expect(stored()).toEqual([expect.objectContaining({ sealed_ref: null })]);
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'sent' });
    expect(fake.place.mock.lastCall[3].ref).toEqual({});
  });
});

describe('confirmOrder', () => {
  it('places the stored order once and tells what became of it', async () => {
    const { warnings, ...shown } = await previewOrder(USER, LIMIT);
    fake.place.mockResolvedValue({ status: 'waiting', brokerOrderId: 'b-1', url: 'https://broker.test/orders/b-1' });
    vi.setSystemTime(NOW + MINUTE);
    const order = await confirmOrder(USER, shown.id);
    expect(order).toEqual({
      ...shown, warnings: [], status: 'waiting', brokerOrderId: 'b-1', url: 'https://broker.test/orders/b-1',
      expiresAt: fromDatabase(5 * MINUTE), secondsLeft: null, confirmedAt: fromDatabase(MINUTE),
    });
    expect(warnings).toHaveLength(1); // they belong to the preview
    expect(fake.place).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ credentials: { token: 'test-value' }, isPaper: false }),
      'acc-1',
      { symbol: 'AAPL', side: 'buy', quantity: 2, type: 'limit', limitPrice: 99.5 },
      { instrument: shown.instrument, price: 100, fees: 1, ref: { quoteId: 'test-ref' } },
      shown.id,
      NOW + 2 * MINUTE, // a minute after it was confirmed, when it may not go out any more
    );
    expect(stored()).toEqual([expect.objectContaining({ status: 'waiting', broker_order_id: 'b-1', confirmed_at: at(MINUTE), updated_at: at(MINUTE) })]);
    expect(await getOrder(USER, shown.id)).toMatchObject({ status: 'waiting', brokerOrderId: 'b-1' });
  });

  it('keeps a word of warning that comes with an order that went out', async () => {
    const { id } = await previewOrder(USER, LIMIT);
    fake.place.mockResolvedValue({ status: 'sent', brokerOrderId: 'b-1', url: null, message: 'Check this order.' });
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'sent', brokerOrderId: 'b-1', message: 'Check this order.' });
    expect(await getOrder(USER, id)).toMatchObject({ status: 'sent', message: 'Check this order.' });
  });

  it('sends one order for two confirms at the same time, and one more later', async () => {
    const { id } = await previewOrder(USER, LIMIT);
    const answers = await Promise.all([confirmOrder(USER, id), confirmOrder(USER, id)]);
    expect(answers.map((order) => order.id)).toEqual([id, id]);
    expect(answers.map((order) => order.status).toSorted()).toEqual(['sending', 'sent']);
    expect(await confirmOrder(USER, id)).toMatchObject({ id, status: 'sent', brokerOrderId: 'b-1' });
    expect(fake.place).toHaveBeenCalledTimes(1);
  });

  it('does not send a preview that is over', async () => {
    const { id } = await previewOrder(USER, LIMIT);
    vi.setSystemTime(NOW + 5 * MINUTE);
    await expect(confirmOrder(USER, id)).rejects.toThrow(withCode('PREVIEW_EXPIRED'));
    expect(fake.place).not.toHaveBeenCalled();
    expect(stored()[0]).toMatchObject({ status: 'previewed' });
  });

  it('does not send a preview that ends while it is being claimed', async () => {
    const { id } = await previewOrder(USER, LIMIT);
    db.fail = ({ action }) => { if (action === 'update') changeOrders({ expires_at: at(-1) }); return null; };
    await expect(confirmOrder(USER, id)).rejects.toThrow(withCode('PREVIEW_EXPIRED'));
    expect(fake.place).not.toHaveBeenCalled();
  });

  it.each(['user-2', 'user-1'])('answers 404 to an order that %s does not have', async (user) => {
    const { id } = await previewOrder(USER, LIMIT);
    const orderId = user === USER.id ? '00000000-0000-4000-8000-000000000000' : id;
    await expect(confirmOrder({ id: user }, orderId)).rejects.toThrow(withCode('NOT_FOUND'));
    await expect(getOrder({ id: user }, orderId)).rejects.toThrow(withCode('NOT_FOUND'));
    expect(fake.place).not.toHaveBeenCalled();
    expect(stored()[0]).toMatchObject({ status: 'previewed' });
  });

  it('answers 404 to an ID that is none, which Postgres would call an error', async () => {
    for (const id of ['1', 'preview', '../orders', undefined]) await expect(confirmOrder(USER, id)).rejects.toThrow(withCode('NOT_FOUND'));
    expect(db.calls.filter((call) => call.table === 'broker_orders')).toEqual([]);
  });

  it.each([
    ['the user is not listed any more', { BROKER_OWNER_IDS: '' }, 'Your sign-in can only use practice accounts on this site.'],
    ['real orders were switched off', { LIVE_ORDERS: '' }, 'Real orders are switched off on this site.'],
    ['the limit for one order was lowered', { ORDER_MAX_USD: '150' }, 'This order is worth $199.00. One real order can be at most $150.00 on this site.'],
    ['the limit for a day was lowered', { ORDER_DAILY_MAX_USD: '150' }, 'With this order, your real orders of the last 24 hours would be worth $199.00. They can be at most $150.00 on this site.'],
  ])('sends nothing when %s since the preview', async (_name, settings, message) => {
    const { id } = await previewOrder(USER, LIMIT);
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
    expect(await confirmOrder(USER, id)).toMatchObject({ id, status: 'refused', message });
    expect(fake.place).not.toHaveBeenCalled();
    expect(stored()[0]).toMatchObject({ status: 'refused', message });
  });

  it('checks none of this for practice money', async () => {
    await usePaper();
    const { id } = await previewOrder(USER, LIMIT);
    vi.stubEnv('BROKER_OWNER_IDS', '');
    vi.stubEnv('LIVE_ORDERS', '');
    vi.stubEnv('ORDER_MAX_USD', '1');
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'sent' });
    expect(fake.checkFunds).not.toHaveBeenCalled();
  });

  describe('when the cash or the shares may be gone since the preview', () => {
    it('asks the broker again before a real order, and sends nothing after a no', async () => {
      const [first, second] = [await previewOrder(USER, LIMIT), await previewOrder(USER, LIMIT)];
      expect(fake.checkFunds).not.toHaveBeenCalled(); // the preview of a broker has the same check
      expect(await confirmOrder(USER, first.id)).toMatchObject({ status: 'sent' });
      vi.setSystemTime(NOW + 61_000);
      expect(fake.checkFunds).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ credentials: { token: 'test-value' }, isPaper: false }),
        'acc-1',
        { symbol: 'AAPL', side: 'buy', quantity: 2, type: 'limit', limitPrice: 99.5 },
        { instrument: first.instrument, price: 100, fees: 1, ref: { quoteId: 'test-ref' } },
      );
      fake.checkFunds.mockRejectedValue(new BrokerError('REFUSED', NO_CASH));
      expect(await confirmOrder(USER, second.id)).toMatchObject({ status: 'refused', message: NO_CASH });
      expect(fake.place).toHaveBeenCalledTimes(1);
      expect(stored()[1]).toMatchObject({ status: 'refused', message: NO_CASH });
    });

    it('asks with the price of that moment for a market order', async () => {
      const { id } = await previewOrder(USER, MARKET);
      fake.latestPrice.mockResolvedValue(100.9);
      expect(await confirmOrder(USER, id)).toMatchObject({ status: 'sent' });
      expect(fake.checkFunds.mock.calls.map(([, , , { price }]) => price)).toEqual([100.9]);
    });

    it.each(adapters.map((adapter) => [adapter.id, adapter]))('can ask %s', (_id, adapter) => {
      expect(adapter.checkFunds).toBeInstanceOf(Function);
    });
  });

  describe('next to another real order at the same account', () => {
    const SALE = { ...LIMIT, side: 'sell', quantity: '10' };

    it('sends at most one of two sales of the same ten shares that are confirmed at the same moment', async () => {
      const [first, second] = [await previewOrder(USER, SALE), await previewOrder(USER, SALE)];
      const answers = await Promise.all([confirmOrder(USER, first.id), confirmOrder(USER, second.id)]);
      expect(fake.place.mock.calls.length).toBeLessThan(2);
      const refused = answers.filter(({ status }) => status !== 'sent');
      expect(refused.length).toBeGreaterThan(0);
      for (const order of refused) expect(order).toMatchObject({ status: 'refused', message: ANOTHER });
    });

    it('sends nothing 30 seconds after the first one, and the next one after 61', async () => {
      const [first, second, third] = [await previewOrder(USER, LIMIT), await previewOrder(USER, LIMIT), await previewOrder(USER, LIMIT)];
      expect(await confirmOrder(USER, first.id)).toMatchObject({ status: 'sent' });
      fake.listAccounts.mockClear();
      vi.setSystemTime(NOW + 30_000);
      expect(await confirmOrder(USER, second.id)).toMatchObject({ status: 'refused', message: ANOTHER });
      expect(fake.listAccounts).not.toHaveBeenCalled(); // no broker was asked
      expect(stored()[1]).toMatchObject({ status: 'refused', message: ANOTHER });
      vi.setSystemTime(NOW + 61_000); // the refused one does not count
      expect(await confirmOrder(USER, third.id)).toMatchObject({ status: 'sent' });
      expect(fake.place).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['is sent', async () => ({ status: 'sent', brokerOrderId: 'b-1', url: null })], ['waits', async () => ({ status: 'waiting', brokerOrderId: 'b-1', url: null })],
      ['is not known', async () => { throw new BrokerError('UNKNOWN_OUTCOME'); }],
    ])('counts the minute from the outcome of one that %s, which may come long after its yes', async (_name, outcome) => {
      const [first, second, third] = [await previewOrder(USER, LIMIT), await previewOrder(USER, LIMIT), await previewOrder(USER, LIMIT)];
      fake.place.mockImplementationOnce(async () => { vi.setSystemTime(NOW + 70_000); return outcome(); });
      await confirmOrder(USER, first.id);
      vi.setSystemTime(NOW + 71_000);
      expect(await confirmOrder(USER, second.id)).toMatchObject({ status: 'refused', message: ANOTHER });
      vi.setSystemTime(NOW + 131_000);
      expect(await confirmOrder(USER, third.id)).toMatchObject({ status: 'sent' });
      expect(fake.place).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['sent', 60, true], ['sent', 61, false], ['sending', 1, false],
    ])('that was confirmed 121 seconds ago, is %s and changed last %i seconds ago: held back is %j', async (status, seconds, isHeldBack) => {
      const { id } = await previewOrder(USER, LIMIT);
      addOrder(status, 121, { updated_at: at(-1000 * seconds) });
      expect(await confirmOrder(USER, id)).toMatchObject(isHeldBack ? { status: 'refused', message: ANOTHER } : { status: 'sent' });
    });

    it.each([
      ['sending', 90, true], ['sending', 120, true], ['sending', 121, false],
      ...['sent', 'waiting', 'unknown'].flatMap((status) => [[status, 60, true], [status, 61, false]]),
      ...['drafted', 'refused', 'question', 'previewed'].map((status) => [status, 1, false]),
    ])('that is %s and was confirmed %i seconds ago: held back is %j', async (status, seconds, isHeldBack) => {
      const { id } = await previewOrder(USER, LIMIT);
      addOrder(status, seconds);
      expect(await confirmOrder(USER, id)).toMatchObject(isHeldBack ? { status: 'refused', message: ANOTHER } : { status: 'sent' });
      expect(fake.place).toHaveBeenCalledTimes(isHeldBack ? 0 : 1);
    });

    it.each([
      ['at another account', { account_id: 'acc-0' }], ['at another broker', { broker: 'other' }], ['of another user', { user_id: 'user-2' }], ['with practice money', { is_paper: true }],
    ])('does not wait for one %s', async (_name, change) => {
      const { id } = await previewOrder(USER, LIMIT);
      for (const status of ['sending', 'sent']) addOrder(status, 1, change);
      expect(await confirmOrder(USER, id)).toMatchObject({ status: 'sent' });
    });

    it('lets practice orders follow each other at once', async () => {
      await usePaper();
      const previews = [await previewOrder(USER, SALE), await previewOrder(USER, SALE)];
      addOrder('sending', 1, { is_paper: false });
      const answers = await Promise.all(previews.map(({ id }) => confirmOrder(USER, id)));
      expect(answers.map(({ status }) => status)).toEqual(['sent', 'sent']);
    });

    it('sends nothing when the other orders cannot be read', async () => {
      const { id } = await previewOrder(USER, LIMIT);
      fake.listAccounts.mockClear();
      db.fail = ({ action, filters }) => (action === 'select' && filters.some(([, column]) => column === 'account_id')
        ? { code: 'XX000', message: 'database secret-host unavailable' } : null);
      expect(await confirmOrder(USER, id)).toMatchObject({ status: 'refused', message: FAILED });
      expect(fake.listAccounts).not.toHaveBeenCalled();
      expect(fake.place).not.toHaveBeenCalled();
    });
  });

  // The limits hold for all accounts together, and only one order at a time goes out at one of them.
  const ELSEWHERE = { accountId: 'acc-0' };

  it('does not send two orders at the same time that together pass the limit of a day', async () => {
    vi.stubEnv('ORDER_DAILY_MAX_USD', '300');
    const [first, second] = [await previewOrder(USER, LIMIT), await previewOrder(USER, { ...MARKET, ...ELSEWHERE })];
    const answers = await Promise.all([confirmOrder(USER, first.id), confirmOrder(USER, second.id)]);
    expect(answers.map(({ message }) => message)).not.toContain(ANOTHER);
    expect(answers.filter((order) => order.status === 'sent').length).toBeLessThan(2);
    expect(fake.place.mock.calls.length).toBeLessThan(2);
  });

  it('sends them one after the other as far as the limit goes', async () => {
    vi.stubEnv('ORDER_DAILY_MAX_USD', '400');
    const previews = [await previewOrder(USER, MARKET), await previewOrder(USER, MARKET), await previewOrder(USER, MARKET)];
    const statuses = [];
    for (const [i, { id }] of previews.entries()) {
      vi.setSystemTime(NOW + i * 61_000);
      statuses.push((await confirmOrder(USER, id)).status);
    }
    expect(statuses).toEqual(['sent', 'sent', 'refused']);
  });

  it.each([
    ['moved by 1.1%', 101.1, `The price has moved by more than 1% since the preview, so nothing was sent. ${REVIEW_AGAIN}`],
    ['fell by 1.1%', 98.9, `The price has moved by more than 1% since the preview, so nothing was sent. ${REVIEW_AGAIN}`],
    ['is not known', null, `The broker gave no price for AAPL just now, so nothing was sent. ${REVIEW_AGAIN}`],
  ])('does not send a market order when the price %s', async (_name, price, message) => {
    const { id } = await previewOrder(USER, MARKET);
    fake.latestPrice.mockResolvedValue(price);
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'refused', message });
    expect(fake.latestPrice).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ isPaper: false }), 'acc-1', expect.objectContaining({ price: 100, ref: { quoteId: 'test-ref' } }),
    );
    expect(fake.place).not.toHaveBeenCalled();
    expect(stored()[0]).toMatchObject({ status: 'refused' });
  });

  it('passes on that the price is too old for a market order', async () => {
    const { id } = await previewOrder(USER, MARKET);
    const old = 'The last price for AAPL is from Dec 28, 2026, 9:54 AM in New York. That is too old for a market order. Use a limit order.';
    fake.latestPrice.mockRejectedValue(new BrokerError('REFUSED', old));
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'refused', message: old });
    expect(fake.place).not.toHaveBeenCalled();
  });

  it.each([
    ['one order', { ORDER_MAX_USD: '1000' }, 'This order is worth $1,009.00. One real order can be at most $1,000.00 on this site.'],
    ['a day', { ORDER_MAX_USD: '2000', ORDER_DAILY_MAX_USD: '1000' },
      'With this order, your real orders of the last 24 hours would be worth $1,009.00. They can be at most $1,000.00 on this site.'],
  ])('checks a market order against the limit of %s with the price just before sending', async (_name, settings, message) => {
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
    const [first, second] = [await previewOrder(USER, { ...MARKET, quantity: '10' }), await previewOrder(USER, { ...MARKET, quantity: '10' })];
    fake.latestPrice.mockResolvedValue(100.9);
    expect(await confirmOrder(USER, first.id)).toMatchObject({ status: 'refused', message });
    expect(fake.place).not.toHaveBeenCalled();
    fake.latestPrice.mockResolvedValue(100);
    expect(await confirmOrder(USER, second.id)).toMatchObject({ status: 'sent' });
  });

  describe('when the price of a market order has risen a little since the preview', () => {
    const TEN = { ...MARKET, quantity: '10' }; // $1,000 in the preview, $1,009 when it is sent
    beforeEach(() => {
      vi.stubEnv('ORDER_MAX_USD', '2000');
      fake.latestPrice.mockResolvedValue(100.9);
    });

    it('counts it in the day with the price it was sent at', async () => {
      const { id } = await previewOrder(USER, TEN);
      expect(await confirmOrder(USER, id)).toMatchObject({ status: 'sent', value: 1009 });
      expect(await getOrder(USER, id)).toMatchObject({ status: 'sent', value: 1009 });
      expect(await spentLastDay(USER.id)).toBe(1009);
      vi.stubEnv('ORDER_DAILY_MAX_USD', '2008');
      await expect(previewOrder(USER, TEN)).rejects.toThrow(withCode('REFUSED',
        'With this order, your real orders of the last 24 hours would be worth $2,009.00. They can be at most $2,008.00 on this site.'));
    });

    it('has stored that before the order goes out, so an order without an answer counts the same', async () => {
      const { id } = await previewOrder(USER, TEN);
      const whileSending = [];
      fake.place.mockImplementation(async () => {
        whileSending.push(await spentLastDay(USER.id));
        throw new BrokerError('UNKNOWN_OUTCOME');
      });
      expect(await confirmOrder(USER, id)).toMatchObject({ status: 'unknown', value: 1009 });
      expect(whileSending).toEqual([1009]);
      expect(await spentLastDay(USER.id)).toBe(1009);
    });

    it('does not send two at the same time that pass the limit of a day only at that price', async () => {
      vi.stubEnv('ORDER_DAILY_MAX_USD', '2010');
      const [first, second] = [await previewOrder(USER, TEN), await previewOrder(USER, { ...TEN, ...ELSEWHERE })];
      const answers = await Promise.all([confirmOrder(USER, first.id), confirmOrder(USER, second.id)]);
      expect(answers.map(({ message }) => message)).not.toContain(ANOTHER);
      expect(fake.place.mock.calls.length).toBeLessThan(2);
    });

    it('sends nothing when that cannot be stored', async () => {
      const { id } = await previewOrder(USER, TEN);
      db.fail = ({ action, values }) => (action === 'update' && 'value' in values ? { code: 'XX000', message: 'database unavailable' } : null);
      expect(await confirmOrder(USER, id)).toMatchObject({ status: 'refused', message: FAILED });
      expect(fake.place).not.toHaveBeenCalled();
    });
  });

  describe('when the shares of a limit sale are worth something else than in the preview', () => {
    const SALE = { ...LIMIT, side: 'sell', quantity: '10', limitPrice: '95' }; // $1,000 in the preview, at $100

    it.each([[105, 1050], [98, 980], [90, 950]])('counts it at $%d a share as $%d, the price just read or the limit', async (price, value) => {
      vi.stubEnv('ORDER_MAX_USD', '2000');
      const { id } = await previewOrder(USER, SALE);
      fake.checkFunds.mockResolvedValue(price);
      expect(await confirmOrder(USER, id)).toMatchObject({ status: 'sent', value, price: 100 });
      expect(await getOrder(USER, id)).toMatchObject({ value });
      expect(await spentLastDay(USER.id)).toBe(value);
    });

    it.each([
      ['one order', { ORDER_MAX_USD: '1049' }, 'This order is worth $1,050.00. One real order can be at most $1,049.00 on this site.'],
      ['a day', { ORDER_MAX_USD: '2000', ORDER_DAILY_MAX_USD: '1049' },
        'With this order, your real orders of the last 24 hours would be worth $1,050.00. They can be at most $1,049.00 on this site.'],
    ])('holds that against the limit of %s', async (_name, settings, message) => {
      for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
      const { id } = await previewOrder(USER, SALE);
      fake.checkFunds.mockResolvedValue(105);
      expect(await confirmOrder(USER, id)).toMatchObject({ status: 'refused', message });
      expect(fake.place).not.toHaveBeenCalled();
    });

    it.each([undefined, null, 0])('keeps the value of the preview when the broker gives %j', async (price) => {
      const { id } = await previewOrder(USER, SALE);
      fake.checkFunds.mockResolvedValue(price);
      expect(await confirmOrder(USER, id)).toMatchObject({ status: 'sent', value: 1000 });
      expect(fake.latestPrice).not.toHaveBeenCalled(); // an old price would stop every limit sale at night
    });

    it('counts a market order at its latest price all the same', async () => {
      vi.stubEnv('ORDER_MAX_USD', '2000');
      const { id } = await previewOrder(USER, { ...SALE, type: 'market' });
      fake.latestPrice.mockResolvedValue(100.9);
      fake.checkFunds.mockResolvedValue(105);
      expect(await confirmOrder(USER, id)).toMatchObject({ status: 'sent', value: 1009 });
    });
  });

  it('does not send a market order when the market has closed since the preview', async () => {
    setTime('2026-12-28T20:58:00Z');
    const { id } = await previewOrder(USER, MARKET);
    setTime('2026-12-28T21:00:00Z');
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'refused', message: CLOSED });
    expect(fake.latestPrice).not.toHaveBeenCalled();
    expect(fake.place).not.toHaveBeenCalled();
  });

  it.each([['latestPrice', 100], ['checkFunds', undefined]])('does not send a market order when the market closes while the broker is asked for %s', async (method, answer) => {
    setTime('2026-12-28T20:59:50Z');
    const [market, limit] = [await previewOrder(USER, MARKET), await previewOrder(USER, LIMIT)];
    fake[method].mockImplementation(async () => { setTime('2026-12-28T21:00:00Z'); return answer; });
    expect(await confirmOrder(USER, market.id)).toMatchObject({ status: 'refused', message: CLOSED });
    expect(fake.place).not.toHaveBeenCalled();
    expect(await confirmOrder(USER, limit.id)).toMatchObject({ status: 'sent' });
  });

  // After two minutes the reader is told that the outcome is not known, so an order must not go out that late.
  describe('when the time between the claim and sending is long', () => {
    const slowBroker = (ms) => fake.listAccounts.mockImplementation(async () => { vi.setSystemTime(NOW + ms); return [account()]; });
    const slowFunds = (ms) => fake.checkFunds.mockImplementation(async () => { vi.setSystemTime(NOW + ms); });
    const slowDatabase = (ms) => {
      db.fail = ({ table, filters }) => {
        if (table === 'broker_orders' && filters.some(([test]) => test === 'gte')) vi.setSystemTime(NOW + ms);
        return null;
      };
    };

    it.each([['the broker', slowBroker], ['the last question to the broker', slowFunds], ['the database', slowDatabase]])('sends nothing after 60 seconds, because %s is slow', async (_name, slow) => {
      const [first, second] = [await previewOrder(USER, LIMIT), await previewOrder(USER, LIMIT)];
      slow(MINUTE);
      expect(await confirmOrder(USER, first.id)).toMatchObject({ status: 'sent' });
      stored().shift(); // else the second one waits for it
      vi.setSystemTime(NOW);
      slow(MINUTE + 1);
      expect(await confirmOrder(USER, second.id)).toMatchObject({ status: 'refused', message: TOO_LONG });
      expect(fake.place).toHaveBeenCalledTimes(1);
      expect(stored().at(-1)).toMatchObject({ status: 'refused', message: TOO_LONG });
    });

    it('sends nothing for a market order, or on a practice account, either', async () => {
      await usePaper();
      const { id } = await previewOrder(USER, MARKET);
      fake.latestPrice.mockImplementation(async () => { vi.setSystemTime(NOW + MINUTE + 1); return 100; });
      expect(await confirmOrder(USER, id)).toMatchObject({ status: 'refused', message: TOO_LONG });
      expect(fake.place).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['UNREACHABLE', 'listAccounts'], ['RATE_LIMITED', 'listAccounts'], ['UNREACHABLE', 'latestPrice'], ['RATE_LIMITED', 'latestPrice'],
    ['UNREACHABLE', 'checkFunds'], ['RATE_LIMITED', 'checkFunds'],
  ])('says that nothing was sent after %s from %s, and logs what was behind it', async (code, method) => {
    const { id } = await previewOrder(USER, MARKET);
    fake[method].mockRejectedValue(new BrokerError(code, undefined, { cause: new TypeError('fetch failed: test-value') }));
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'refused', message: NOT_REACHED });
    expect(stored()[0]).toMatchObject({ status: 'refused', message: NOT_REACHED });
    expect(fake.place).not.toHaveBeenCalled();
    expect(console.warn.mock.calls).toEqual([[`Broker error ${code}:`, 'TypeError']]);
  });

  it('logs what is behind an unknown outcome', async () => {
    const { id } = await previewOrder(USER, LIMIT);
    fake.place.mockRejectedValue(new BrokerError('UNKNOWN_OUTCOME', undefined, { cause: new DOMException('test-value', 'TimeoutError') }));
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'unknown', message: UNKNOWN });
    expect(console.warn.mock.calls).toEqual([['Broker error UNKNOWN_OUTCOME:', 'TimeoutError']]);
  });

  it('sends a market order whose price moved by 1%, and does not ask for a limit order', async () => {
    const [market, limit] = [await previewOrder(USER, MARKET), await previewOrder(USER, { ...LIMIT, ...ELSEWHERE })];
    fake.latestPrice.mockResolvedValue(101);
    expect(await confirmOrder(USER, market.id)).toMatchObject({ status: 'sent' });
    expect(await confirmOrder(USER, limit.id)).toMatchObject({ status: 'sent' });
    expect(fake.latestPrice).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['is a real one now', [account({ isPaper: false })], 'The connected account is no longer the one in the preview, so nothing was sent.'],
    ['is another one now', [account({ id: 'acc-2', isPaper: true })], 'This account could not be found. It may belong to an earlier connection.'],
    ['cannot trade any more', [account({ isPaper: true, canTrade: false, reason: 'This account is closed.' })], 'This account is closed.'],
  ])('sends nothing when the connected account %s', async (_name, accounts, message) => {
    await usePaper();
    const { id } = await previewOrder(USER, LIMIT);
    fake.listAccounts.mockResolvedValue(accounts);
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'refused', message });
    expect(fake.place).not.toHaveBeenCalled();
  });

  it('sends nothing when the connection is gone or needs a new sign-in', async () => {
    const [first, second] = [await previewOrder(USER, LIMIT), await previewOrder(USER, LIMIT)];
    db.rows.broker_connections[0].needs_sign_in = true;
    expect(await confirmOrder(USER, first.id)).toMatchObject({ status: 'refused', message: 'The saved sign-in for this broker no longer works. Please connect it again.' });
    db.rows.broker_connections = [];
    expect(await confirmOrder(USER, second.id)).toMatchObject({ status: 'refused', message: 'Fake is not connected.' });
    expect(fake.place).not.toHaveBeenCalled();
  });

  it('sends nothing when the orders of the day cannot be read, and does not show why', async () => {
    const { id } = await previewOrder(USER, LIMIT);
    db.fail = ({ action, order }) => (action === 'select' && order?.[0] === 'value' ? { code: 'XX000', message: 'database secret-host unavailable' } : null);
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'refused', message: FAILED });
    expect(fake.place).not.toHaveBeenCalled();
  });

  it.each(['REFUSED', 'NOT_TRADABLE', 'SIGN_IN_AGAIN', 'RATE_LIMITED'])('was not placed when the broker says %s', async (code) => {
    const { id } = await previewOrder(USER, LIMIT);
    fake.place.mockRejectedValue(new BrokerError(code, 'Not enough money.'));
    expect(await confirmOrder(USER, id)).toMatchObject({ id, status: 'refused', message: 'Not enough money.', brokerOrderId: null });
    expect(stored()[0]).toMatchObject({ status: 'refused', message: 'Not enough money.' });
    expect(db.rows.broker_connections[0].needs_sign_in).toBe(code === 'SIGN_IN_AGAIN');
    expect(fake.place).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['UNKNOWN_OUTCOME', new BrokerError('UNKNOWN_OUTCOME')], ['UNREACHABLE', new BrokerError('UNREACHABLE')], ['NOT_SET_UP', new BrokerError('NOT_SET_UP')],
    ['no BrokerError', new TypeError('test-value is undefined')], ['a code of another kind', Object.assign(new Error('no'), { code: 'REFUSED' })],
  ])('is not known when placing ends in %s, and never offers to try again', async (_name, error) => {
    const { id } = await previewOrder(USER, LIMIT);
    fake.place.mockRejectedValue(error);
    const order = await confirmOrder(USER, id);
    expect(order).toMatchObject({ id, status: 'unknown', message: UNKNOWN });
    expect(order.message).not.toMatch(/again/i);
    expect(stored()[0]).toMatchObject({ status: 'unknown', message: UNKNOWN });
    expect(console.error.mock.calls).toEqual([[`It is not known whether order ${id} was placed:`, error.code ?? error.name]]);
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'unknown' });
    expect(fake.place).toHaveBeenCalledTimes(1);
  });

  it('is not known when the broker took it and answered with nothing', async () => {
    const { id } = await previewOrder(USER, LIMIT);
    fake.place.mockResolvedValue(undefined);
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'unknown', message: UNKNOWN });
  });

  it.each([
    ['sent', async () => ({ status: 'sent', brokerOrderId: 'b-1', url: null }), { status: 'sent', brokerOrderId: 'b-1' }],
    ['refused', async () => { throw new BrokerError('REFUSED', 'No.'); }, { status: 'refused', message: 'No.' }],
  ])('tells the outcome even when it cannot be saved: %s', async (_name, place, outcome) => {
    const { id } = await previewOrder(USER, LIMIT);
    fake.place.mockImplementation(place);
    db.fail = ({ action, values }) => (action === 'update' && values.status !== 'sending' ? { code: 'XX000', message: 'database unavailable' } : null);
    expect(await confirmOrder(USER, id)).toMatchObject({ id, ...outcome });
    expect(console.error).toHaveBeenCalledTimes(1);
    // What is stored still says that it was claimed, so it cannot be sent again.
    expect(await confirmOrder(USER, id)).toMatchObject({ status: 'sending' });
    expect(fake.place).toHaveBeenCalledTimes(1);
  });

  it('is not known when it has been sending for more than two minutes', async () => {
    const { id } = await previewOrder(USER, LIMIT);
    changeOrders({ status: 'sending', confirmed_at: at(0) });
    vi.setSystemTime(NOW + 2 * MINUTE);
    expect(await getOrder(USER, id)).toMatchObject({ status: 'sending', message: null });
    vi.setSystemTime(NOW + 3 * MINUTE);
    const lost = { id, status: 'unknown', message: UNKNOWN };
    expect(await getOrder(USER, id)).toMatchObject(lost);
    expect(await confirmOrder(USER, id)).toMatchObject(lost);
    expect(await listSiteOrders(USER)).toEqual([expect.objectContaining(lost)]);
    expect(fake.place).not.toHaveBeenCalled();
  });
});

describe('answerOrder', () => {
  const QUESTION = 'This fund moves three times as much as its index. Do you want to continue?';
  const NOT_ANSWERED = "The broker's question was not answered, so nothing was sent.";
  const asks = (question = QUESTION, confirmId = 'test-ref-2') => ({ status: 'question', question, ref: { quoteId: 'test-ref', confirmId } });
  /** An order at which the broker asked something. */
  const askedOrder = async (typed = LIMIT) => {
    fake.place.mockResolvedValueOnce(asks());
    return confirmOrder(USER, (await previewOrder(USER, typed)).id);
  };

  it('is about a question that is kept with the order, while what answers it stays on the server', async () => {
    const order = await askedOrder();
    expect(order).toMatchObject({ status: 'question', message: QUESTION, questionId: expect.stringMatching(UUID), brokerOrderId: null, url: null });
    expect(order).not.toHaveProperty('ref');
    expect(await getOrder(USER, order.id)).toEqual(order);
    expect(stored()[0]).toMatchObject({ status: 'question', message: QUESTION, sealed_ref: expect.stringMatching(/^v1\./) });
    expect(JSON.stringify(stored())).not.toContain('test-ref');
    expect(await spentLastDay(USER.id)).toBe(0); // nothing was sent
  });

  it('sends the yes once, and never places the order again', async () => {
    const { id, questionId } = await askedOrder();
    vi.setSystemTime(NOW + MINUTE);
    const order = await answerOrder(USER, id, questionId);
    expect(order).toMatchObject({ id, status: 'sent', brokerOrderId: 'b-2', message: null, questionId: null, confirmedAt: fromDatabase(MINUTE) });
    expect(fake.answer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ credentials: { token: 'test-value' }, isPaper: false }), 'acc-1', { quoteId: 'test-ref', confirmId: 'test-ref-2' }, id,
    );
    expect(await answerOrder(USER, id, questionId)).toEqual(order);
    expect(await confirmOrder(USER, id)).toEqual(order);
    expect(fake.answer).toHaveBeenCalledTimes(1);
    expect(fake.place).toHaveBeenCalledTimes(1);
    expect(await spentLastDay(USER.id)).toBe(199);
  });

  it('sends one yes for two presses at the same time', async () => {
    const { id, questionId } = await askedOrder();
    const answers = await Promise.all([answerOrder(USER, id, questionId), answerOrder(USER, id, questionId)]);
    expect(answers.map(({ status, message }) => [status, message]).toSorted()).toEqual([['sending', null], ['sent', null]]);
    expect(fake.answer).toHaveBeenCalledTimes(1);
  });

  it('can lead to a second question, which waits for its own answer', async () => {
    const { id, questionId } = await askedOrder();
    vi.setSystemTime(NOW + 9 * MINUTE);
    fake.answer.mockResolvedValueOnce(asks('Really?', 'test-ref-3'));
    const second = await answerOrder(USER, id, questionId);
    expect(second).toMatchObject({ status: 'question', message: 'Really?' });
    vi.setSystemTime(NOW + 18 * MINUTE); // its ten minutes are its own
    expect(await answerOrder(USER, id, second.questionId)).toMatchObject({ status: 'sent', brokerOrderId: 'b-2', message: null });
    expect(fake.answer.mock.calls.map(([, , ref]) => ref.confirmId)).toEqual(['test-ref-2', 'test-ref-3']);
    expect(fake.place).toHaveBeenCalledTimes(1);
  });

  it('is a yes to one question only: a second press for the first one shows the second, and sends nothing', async () => {
    const { id, questionId } = await askedOrder();
    fake.answer.mockResolvedValueOnce(asks('Really?', 'test-ref-3'));
    const second = await answerOrder(USER, id, questionId);
    expect(second).toMatchObject({ status: 'question', message: 'Really?', questionId: expect.stringMatching(UUID) });
    expect(second.questionId).not.toBe(questionId);
    expect(await answerOrder(USER, id, questionId)).toEqual(second);
    expect(fake.answer.mock.calls.map(([, , ref]) => ref.confirmId)).toEqual(['test-ref-2']);
  });

  it('sends nothing when the second question comes while the first one is being claimed', async () => {
    const { id, questionId } = await askedOrder();
    const another = '00000000-0000-4000-8000-000000000002';
    db.fail = ({ action }) => { if (action === 'update') changeOrders({ message: 'Really?', question_id: another }); return null; };
    expect(await answerOrder(USER, id, questionId)).toMatchObject({ status: 'question', message: 'Really?', questionId: another });
    expect(fake.answer).not.toHaveBeenCalled();
  });

  it.each([undefined, null, '', 'test', '00000000-0000-4000-8000-000000000002', {}])('sends nothing for a yes to %j, and shows the question', async (other) => {
    const order = await askedOrder();
    expect(await answerOrder(USER, order.id, other)).toEqual(order);
    expect(fake.answer).not.toHaveBeenCalled();
    expect(db.calls.flatMap(({ filters }) => filters)).not.toContainEqual(['eq', 'question_id', other]); // Postgres would call some of these an error
    expect(stored()[0]).toMatchObject({ status: 'question' });
  });

  it('comes too late after ten minutes', async () => {
    const { id, questionId } = await askedOrder();
    vi.setSystemTime(NOW + 10 * MINUTE);
    expect(await getOrder(USER, id)).toMatchObject({ status: 'question' });
    vi.setSystemTime(NOW + 10 * MINUTE + 1);
    const over = { id, status: 'refused', message: NOT_ANSWERED };
    expect(await getOrder(USER, id)).toMatchObject(over);
    expect(await listSiteOrders(USER)).toEqual([expect.objectContaining(over)]);
    expect(await answerOrder(USER, id, questionId)).toMatchObject(over);
    expect(await confirmOrder(USER, id)).toMatchObject(over);
    expect(fake.answer).not.toHaveBeenCalled();
  });

  it('comes too late when the ten minutes end while it is being claimed', async () => {
    const { id, questionId } = await askedOrder();
    db.fail = ({ action }) => { if (action === 'update') changeOrders({ updated_at: at(-10 * MINUTE - 1) }); return null; };
    expect(await answerOrder(USER, id, questionId)).toMatchObject({ status: 'refused', message: NOT_ANSWERED });
    expect(fake.answer).not.toHaveBeenCalled();
  });

  it('is not for an order without a question', async () => {
    const { id, questionId } = await previewOrder(USER, LIMIT);
    expect(await answerOrder(USER, id, questionId)).toMatchObject({ status: 'previewed' });
    await confirmOrder(USER, id);
    expect(await answerOrder(USER, id, questionId)).toMatchObject({ status: 'sent', brokerOrderId: 'b-1' });
    expect(fake.answer).not.toHaveBeenCalled();
  });

  it('is only for the user whose order it is', async () => {
    const { id, questionId } = await askedOrder();
    await expect(answerOrder({ id: 'user-2' }, id, questionId)).rejects.toThrow(withCode('NOT_FOUND'));
    await expect(answerOrder(USER, 'preview')).rejects.toThrow(withCode('NOT_FOUND'));
    expect(fake.answer).not.toHaveBeenCalled();
    expect(stored()[0]).toMatchObject({ status: 'question' });
  });

  it.each([
    ['the user is not listed any more', () => vi.stubEnv('BROKER_OWNER_IDS', ''), 'Your sign-in can only use practice accounts on this site.'],
    ['real orders were switched off', () => vi.stubEnv('LIVE_ORDERS', ''), 'Real orders are switched off on this site.'],
    ['the limit for one order was lowered', () => vi.stubEnv('ORDER_MAX_USD', '150'), 'This order is worth $200.00. One real order can be at most $150.00 on this site.'],
    ['the limit for a day was lowered', () => vi.stubEnv('ORDER_DAILY_MAX_USD', '150'),
      'With this order, your real orders of the last 24 hours would be worth $200.00. They can be at most $150.00 on this site.'],
    ['the price has moved', () => fake.latestPrice.mockResolvedValue(101.1), `The price has moved by more than 1% since the preview, so nothing was sent. ${REVIEW_AGAIN}`],
    ['the market has closed', () => { setTime('2026-12-28T21:00:00Z'); changeOrders({ updated_at: '2026-12-28T20:59:00Z' }); }, CLOSED],
    ['the account cannot trade any more', () => fake.listAccounts.mockResolvedValue([account({ canTrade: false, reason: 'This account is closed.' })]), 'This account is closed.'],
    ['the cash is gone', () => fake.checkFunds.mockRejectedValue(new BrokerError('REFUSED', NO_CASH)), NO_CASH],
    ['checking took too long', () => fake.listAccounts.mockImplementation(async () => { vi.setSystemTime(NOW + MINUTE + 1); return [account()]; }), TOO_LONG],
    ['the broker cannot be reached', () => fake.listAccounts.mockRejectedValue(new BrokerError('UNREACHABLE')), NOT_REACHED],
    ['another order went out a moment ago', () => addOrder('sent', 30), ANOTHER],
    ['another order is on its way', () => addOrder('sending', 90), ANOTHER],
  ])('checks everything again: nothing is sent when %s', async (_name, change, message) => {
    const { id, questionId } = await askedOrder(MARKET);
    change();
    expect(await answerOrder(USER, id, questionId)).toMatchObject({ status: 'refused', message });
    expect(fake.answer).not.toHaveBeenCalled();
    expect(stored()[0]).toMatchObject({ status: 'refused', message });
  });

  it('may end in a refusal, or in nobody knowing', async () => {
    const [first, second] = [await askedOrder(), await askedOrder()];
    fake.answer.mockRejectedValueOnce(new BrokerError('REFUSED', 'The question is over.')).mockRejectedValueOnce(new BrokerError('UNKNOWN_OUTCOME'));
    expect(await answerOrder(USER, first.id, first.questionId)).toMatchObject({ status: 'refused', message: 'The question is over.' });
    expect(await answerOrder(USER, second.id, second.questionId)).toMatchObject({ status: 'unknown', message: UNKNOWN });
    expect(await answerOrder(USER, second.id, second.questionId)).toMatchObject({ status: 'unknown' });
    expect(fake.answer).toHaveBeenCalledTimes(2);
  });

  it('is not known when the answer has been sending for more than two minutes', async () => {
    const { id, questionId } = await askedOrder();
    db.fail = ({ action, values }) => (action === 'update' && values.status !== 'sending' ? { code: 'XX000', message: 'database unavailable' } : null);
    expect(await answerOrder(USER, id, questionId)).toMatchObject({ status: 'sent' });
    expect(await getOrder(USER, id)).toMatchObject({ status: 'sending', message: null });
    vi.setSystemTime(NOW + 3 * MINUTE);
    expect(await getOrder(USER, id)).toMatchObject({ status: 'unknown', message: UNKNOWN });
  });
});

describe('declineOrder', () => {
  const NOT_SENT = 'You chose not to send it, so nothing was ordered.';
  const question = (text) => ({ status: 'question', question: text, ref: { confirmId: 'test-ref-2' } });
  /** An order at which the broker asked something. The broker is not asked again from here on. */
  const askedOrder = async () => {
    fake.place.mockResolvedValueOnce(question('Do you want to continue?'));
    const order = await confirmOrder(USER, (await previewOrder(USER, LIMIT)).id);
    fake.listAccounts.mockClear();
    return order;
  };

  it('stores the no, so that a yes from another tab sends nothing', async () => {
    const order = await askedOrder();
    vi.setSystemTime(NOW + MINUTE);
    const refused = { ...order, status: 'refused', message: NOT_SENT, questionId: null };
    expect(await declineOrder(USER, order.id, order.questionId)).toEqual(refused);
    expect(stored()[0]).toMatchObject({ status: 'refused', message: NOT_SENT, confirmed_at: at(0), updated_at: at(MINUTE) });
    expect(await answerOrder(USER, order.id, order.questionId)).toEqual(refused);
    expect(await confirmOrder(USER, order.id)).toEqual(refused);
    expect(await declineOrder(USER, order.id, order.questionId)).toEqual(refused);
    for (const method of ['answer', 'listAccounts']) expect(fake[method]).not.toHaveBeenCalled();
    expect(await spentLastDay(USER.id)).toBe(0);
  });

  it('comes too late after a yes, and tells how the order stands', async () => {
    const { id, questionId } = await askedOrder();
    const sent = await answerOrder(USER, id, questionId);
    expect(await declineOrder(USER, id, questionId)).toEqual(sent);
    expect(sent).toMatchObject({ status: 'sent', brokerOrderId: 'b-2' });
  });

  it('changes nothing when the yes comes while the no is being stored', async () => {
    const { id, questionId } = await askedOrder();
    db.fail = ({ action }) => { if (action === 'update') changeOrders({ status: 'sending', message: null, confirmed_at: at(0) }); return null; };
    expect(await declineOrder(USER, id, questionId)).toMatchObject({ status: 'sending', message: null });
  });

  it('is a no to one question only', async () => {
    const { id, questionId } = await askedOrder();
    fake.answer.mockResolvedValueOnce(question('Really?'));
    const second = await answerOrder(USER, id, questionId);
    for (const old of [questionId, 'test', '00000000-0000-4000-8000-000000000002']) expect(await declineOrder(USER, id, old)).toEqual(second);
    expect(second).toMatchObject({ status: 'question', message: 'Really?' });
    expect(db.calls.flatMap(({ filters }) => filters)).not.toContainEqual(['eq', 'question_id', 'test']); // Postgres would call this an error
    db.fail = ({ action }) => { if (action === 'update') changeOrders({ question_id: 'the next one' }); return null; };
    expect(await declineOrder(USER, id, second.questionId)).toMatchObject({ status: 'question', questionId: 'the next one' });
  });

  it.each([undefined, null, '', 1, {}])('does not guess the question when it gets %j', async (questionId) => {
    const { id } = await askedOrder();
    await expect(declineOrder(USER, id, questionId)).rejects.toThrow(withCode('BAD_REQUEST'));
    expect(stored()[0]).toMatchObject({ status: 'question' });
  });

  it('is only for the user whose order it is', async () => {
    const { id, questionId } = await askedOrder();
    await expect(declineOrder({ id: 'user-2' }, id, questionId)).rejects.toThrow(withCode('NOT_FOUND'));
    await expect(declineOrder(USER, 'preview', questionId)).rejects.toThrow(withCode('NOT_FOUND'));
    expect(stored()[0]).toMatchObject({ status: 'question' });
  });

  it('does not say that it was stored when it was not', async () => {
    const { id, questionId } = await askedOrder();
    db.fail = ({ action }) => (action === 'update' ? { code: 'XX000', message: 'database unavailable' } : null);
    await expect(declineOrder(USER, id, questionId)).rejects.toThrow('database unavailable');
  });
});

describe('spentLastDay', () => {
  it('counts the real orders of this user that may have been placed in the last 24 hours', async () => {
    await previewOrder(USER, LIMIT);
    const [row] = stored();
    const order = (value, change) => ({ ...row, id: `${value}`, value, status: 'sent', confirmed_at: at(-HOUR), ...change });
    db.rows.broker_orders = [
      order(1, { status: 'sending' }), order(2), order(4, { status: 'waiting' }), order(8, { status: 'drafted' }), order(16, { status: 'unknown' }),
      order(32, { side: 'sell' }), order(64, { confirmed_at: at(-24 * HOUR) }),
      order(1000, { status: 'previewed', confirmed_at: null }), order(1001, { status: 'refused' }), order(1002, { is_paper: true }), order(1005, { status: 'question' }),
      order(1003, { confirmed_at: at(-24 * HOUR - 1) }), order(1004, { user_id: 'user-2' }),
    ];
    expect(await spentLastDay('user-1')).toBe(127);
    expect(await spentLastDay('user-3')).toBe(0);
  });

  it('cannot be made to miss a large order behind a thousand small ones, which is all the database gives at once', async () => {
    await previewOrder(USER, LIMIT);
    const order = (id, value) => ({ ...stored()[0], id, value, status: 'sent', confirmed_at: at(0) });
    db.rows.broker_orders = [...Array.from({ length: 1000 }, (_, i) => order(`small-${i}`, 1)), order('large', 2500)];
    expect(await spentLastDay('user-1')).toBe(3499);
  });
});

describe('listSiteOrders', () => {
  it('has the last 50 orders of this user, newest first, without previews that were never confirmed', async () => {
    await previewOrder(USER, LIMIT);
    const [row] = stored();
    const order = (number, change) => ({ ...row, id: `order-${number}`, status: 'sent', created_at: at(number * MINUTE), ...change });
    db.rows.broker_orders = [
      ...Array.from({ length: 55 }, (_, i) => order(i)), order(60, { status: 'previewed' }), order(61, { user_id: 'user-2' }), order(62, { status: 'refused' }),
    ];
    const orders = await listSiteOrders(USER);
    expect(orders).toHaveLength(50);
    expect(orders.slice(0, 2).map(({ id, status }) => [id, status])).toEqual([['order-62', 'refused'], ['order-54', 'sent']]);
    expect(orders.at(-1).id).toBe('order-6');
    expect(JSON.stringify(orders)).not.toMatch(/sealed|user_id|v1\./);
  });
});
