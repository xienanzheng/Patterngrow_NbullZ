import { createRequestCache } from '../utils/requestCache.js';
import { BrokerError, cleanText, logCause } from './errors.js';
import { money, number } from './numbers.js';
import { checkCash, checkHeld, DELAYED_PRICE, isOver, noBorrowing, openPurchaseProblem, roomFor } from './orderRules.js';
import { snaptradeClient } from './snaptradeClient.js';
import { fromBroker, withDot } from './symbols.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOT_CHECKED = "SnapTrade could not check this order with your broker. The value is this site's own estimate.";
const MISMATCH = "Your broker's answer does not match what you confirmed. Check this order in your broker's app now.";
const NO_TIME = 'SnapTrade gives no time with this price, so an old price or a halted stock cannot be seen. A limit order is safer.';
const NO_LIST = "SnapTrade cannot read the open orders of this account, so this order cannot be sent from here. Nothing was sent. Please use your broker's app.";

// SnapTrade has one list of words for an order it has just placed and another for the orders it lists. The others are 'other' here.
const STATUSES = {
  AWAITING_USER_APPROVAL: 'waiting for you',
  NONE: 'open',
  PENDING: 'open',
  ACCEPTED: 'open',
  QUEUED: 'open',
  TRIGGERED: 'open',
  ACTIVATED: 'open',
  PENDING_RISK_REVIEW: 'open',
  CONTINGENT_ORDER: 'open',
  PARTIAL: 'partly filled',
  PARTIALLY_EXECUTED: 'partly filled',
  EXECUTED: 'filled',
  CANCELED: 'cancelled',
  PARTIAL_CANCELED: 'cancelled',
  REJECTED: 'rejected',
  FAILED: 'rejected',
  EXPIRED: 'expired',
};
// SnapTrade calls an order finished with one of these. With any other word it may still be filled.
const FINAL = ['EXECUTED', 'CANCELED', 'REJECTED', 'FAILED', 'EXPIRED', 'REPLACED'];
const SHARES = ['stock', 'etf', 'adr']; // the kinds that are counted and priced in shares
const OTHERS = 'still open or not counted yet'; // the other orders that count. SnapTrade may have read the account before some were filled.

const inNewYork = (options) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ...options });
const [clock, calendar] = [inNewYork({ timeStyle: 'short' }), inNewYork({ dateStyle: 'medium' })];

const request = ({ credentials }, ...args) => snaptradeClient(credentials).request(...args);

/** An answer of another shape is not an empty list. */
function list(value) {
  if (!Array.isArray(value)) throw new BrokerError('UNREACHABLE');
  return value;
}

/** The address of something in an account. The ID may come from the reader's browser, and '..' in an address leads elsewhere. */
function inAccount(accountId, what) {
  if (!/^[\w-]+$/.test(accountId ?? '')) throw new BrokerError('NOT_FOUND', 'This account could not be found.');
  return `/accounts/${accountId}/${what}`;
}

const kept = createRequestCache();
const readings = new Map(); // a number for each account, so that nothing read before an order is used after it
const accountKey = ({ credentials }, accountId) => `${credentials.clientId}:${accountId}`;

/** Balances or positions, kept for a minute: a personal key may ask about one account ten times a minute. */
function read(ctx, accountId, what) {
  const key = accountKey(ctx, accountId);
  return kept(`${key}:${readings.get(key) ?? 0}:${what}`, () => request(ctx, 'GET', inAccount(accountId, what)), () => MINUTE);
}

/** After this, balances and positions are read anew. */
function forget(ctx, accountId) {
  const key = accountKey(ctx, accountId);
  readings.set(key, (readings.get(key) ?? 0) + 1);
}

/** When SnapTrade read this at the broker, or NaN when it does not say. */
const readAt = ({ data_freshness: freshness }) => Date.parse(freshness?.as_of);

/** A warning when SnapTrade read this over an hour ago, or null. */
function ageWarning(answer) {
  const time = readAt(answer);
  if (!(Date.now() - time > HOUR)) return null;
  const day = calendar.format(time);
  const on = day === calendar.format(Date.now()) ? '' : ` on ${day}`;
  return `SnapTrade last read this account at ${clock.format(time)} New York time${on}. Newer trades are not counted.`;
}

/** Null when one of them is not known. */
const sum = (numbers) => (numbers.includes(null) ? null : numbers.reduce((total, one) => total + one, 0));

const amountIn = (currency, amounts) => number(amounts?.find((one) => one.currency === currency)?.amount);

/** That of the total. Without a total US dollars, or else the only one in which there is cash. */
function currencyOf({ net_value: total, cash }) {
  if (total) return total.currency ?? null;
  const currencies = cash?.map((one) => one.currency) ?? [];
  if (currencies.includes('USD')) return 'USD';
  return currencies.length === 1 ? currencies[0] : null;
}

/** Places or cancels an order. Without a clear answer it may have happened too, so that counts as well. */
async function changeOrders(ctx, accountId, path, options) {
  try {
    return await request(ctx, 'POST', path, options);
  } finally {
    forget(ctx, accountId);
  }
}

/** Why an account takes no orders, or null. What SnapTrade does not say counts as a no, except whether the account is open. */
function whyNoOrders(partner, connection, account) {
  const { slug, allows_trading: allowsTrading } = connection?.brokerage ?? {};
  if (partner.can_access_trades !== true) return 'Your SnapTrade key cannot place orders.';
  if (partner.can_access_orders === false) return 'Your SnapTrade key cannot read recent orders, so this site cannot check an order before sending it.';
  if (connection?.disabled !== false) return 'This brokerage has to be connected again.';
  if (!partner.allowed_brokerages?.some((one) => one.slug === slug)) return 'Your SnapTrade key cannot place orders at this brokerage.';
  if (connection.type !== 'trade') return 'This brokerage was connected for viewing only.';
  if (allowsTrading !== true) return 'SnapTrade can only view accounts at this brokerage.';
  if ((account.status ?? 'open') !== 'open') return 'This account is closed or not available.';
  return null;
}

/** Whether connecting again would help: the connection is broken, or was made for viewing where orders are possible. */
const canRepair = ({ disabled, type, brokerage }) => disabled !== false || (type !== 'trade' && brokerage?.allows_trading === true);

/** A listing abroad has a suffix for its exchange, also when its price is in US dollars: VUSD.L is in London. */
const isUsListing = ({ symbol, raw_symbol: withoutSuffix }) => symbol === withoutSuffix;

/** The stock or fund, as SnapTrade describes it. Never a guess between two. */
async function findStock(ctx, accountId, symbol) {
  const search = async (path) => list(await request(ctx, 'POST', path, { body: { substring: withDot(symbol) } }))
    .filter((row) => row.id && fromBroker(row.symbol) === symbol && isUsListing(row)
      && row.currency?.code === 'USD' && ['cs', 'et', 'ad'].includes(row.type?.code)); // common stock, fund, depositary receipt
  let stocks = await search(inAccount(accountId, 'symbols'));
  if (!stocks.length) stocks = await search('/symbols'); // for some brokerages the first may not know the stock
  const [stock, another] = stocks;
  if (!stock) throw new BrokerError('NOT_TRADABLE', `SnapTrade found no US stock or fund ${symbol} in US dollars for this account.`);
  if (another) throw new BrokerError('NOT_TRADABLE', `SnapTrade found more than one ${symbol}, so this order cannot be sent.`);
  return stock;
}

/** The orders of the last 24 hours, because only that list comes straight from the broker. The others can be a day old. */
async function recentOrders(ctx, accountId) {
  const { results } = await request(ctx, 'GET', inAccount(accountId, 'orders/recent'), { query: { only_executed: false } });
  return list(results);
}

/** What the recent orders take: `filled` shares, and up to `left` more. Null when that is not known. */
async function otherOrders(ctx, accountId) {
  return (await recentOrders(ctx, accountId)).map((order) => {
    const { status, order_type: type } = order;
    const legs = order.legs?.length ? order.legs : [{}];
    const [ordered, reported, canceled] = [order.total_quantity, order.filled_quantity, order.canceled_quantity].map(number);
    const total = ordered > 0 ? ordered : null; // nobody orders 0 shares, so that says nothing either
    const filled = reported ?? (status === 'EXECUTED' ? total : 0);
    const left = total === null ? null : Math.max(total - filled - canceled, 0);
    // An order of several parts says how often it is done, not how many shares it takes.
    const inShares = (times) => (times && legs.length > 1 ? null : times);
    return {
      legs, filled: inShares(filled), left: FINAL.includes(status) ? 0 : inShares(left), limit: number(type?.limit_price), paid: number(order.execution_price),
      // Not the time it was placed: it may have been filled hours after that.
      filledAt: Date.parse(order.time_executed ?? order.time_updated),
    };
  });
}

/** How many filled shares of an order may be missing in what SnapTrade read at `asOf`. Null when that is not known. */
function filledSince({ filled, filledAt }, asOf) {
  if (filled === 0 || filledAt <= asOf) return 0;
  return asOf ? filled : null;
}

// An order that does not say what it is counts as a sale of any stock, and as a purchase.
const sells = ({ legs }, symbol) => legs.some(({ instrument, action }) => (
  !/^BUY/.test(action) && (!instrument?.symbol || fromBroker(instrument.symbol) === symbol)));
const buys = ({ legs }) => legs.some(({ action }) => !/^SELL/.test(action));

/** What `shares` of a purchase cost at `price`, or null when nobody knows. An option costs a hundred times its price, so that is null too. */
function costOf({ legs: [{ instrument }] }, shares, price) {
  if (shares === 0) return 0;
  return shares && price && SHARES.includes(instrument?.kind) ? shares * price : null;
}

/** SnapTrade's name for the broker of an account. Never fails, because it is only a word in the reason for a refusal. */
async function brokerOf(ctx, accountId) {
  try {
    const [connections, accounts] = await Promise.all([request(ctx, 'GET', '/authorizations'), request(ctx, 'GET', '/accounts/all')]);
    const account = list(accounts.results).find(({ id }) => id === accountId);
    const connection = list(connections).find(({ id }) => id === account?.connection_id);
    return cleanText(connection?.brokerage?.display_name) || 'your broker';
  } catch (error) {
    logCause(error);
    return 'your broker';
  }
}

/** `sales` are the others that may take of the same shares. Gives a warning when the holdings were read long ago, or null. */
async function requireShares(ctx, accountId, order, sales = []) {
  const holdings = await read(ctx, accountId, 'positions/all');
  const taken = sum(sales.flatMap((sale) => [sale.left, filledSince(sale, readAt(holdings))]));
  // Other kinds can have the same ticker, such as a contract on the price of the stock.
  const held = sum(list(holdings.results)
    .filter(({ instrument }) => SHARES.includes(instrument?.kind) && fromBroker(instrument.symbol) === order.symbol)
    .map((position) => number(position.units)));
  const problem = checkHeld(order, held, held === null || taken === null ? null : held - taken, OTHERS);
  if (problem) throw new BrokerError('REFUSED', problem);
  return ageWarning(holdings);
}

/**
 * For when checkOrder does not know how much cash would be left. Gives a warning like requireShares.
 * `purchases` are the others in this account, and `waiting` is what those that are still open may cost.
 */
async function requireCash(ctx, accountId, order, price, { purchases = [], waiting = 0, fees = 0 } = {}) {
  const balances = await read(ctx, accountId, 'balances/v2');
  const spent = sum(purchases.map((purchase) => costOf(purchase, filledSince(purchase, readAt(balances)), purchase.paid)));
  const cash = spent === null ? null : amountIn('USD', balances.cash);
  const problem = checkCash(order, price, cash, { waiting: waiting + spent, others: OTHERS, fees });
  if (problem) throw new BrokerError('REFUSED', problem);
  return ageWarning(balances);
}

async function lastPrice(ctx, accountId, stockId) {
  const quotes = list(await request(ctx, 'GET', inAccount(accountId, 'quotes'), { query: { symbols: stockId } }));
  return number(quotes.find(({ symbol }) => symbol?.id === stockId)?.last_trade_price);
}

const toBody = (accountId, { side, quantity, type, limitPrice }, stockId) => ({
  account_id: accountId,
  action: side.toUpperCase(),
  universal_symbol_id: stockId,
  order_type: type === 'limit' ? 'Limit' : 'Market',
  time_in_force: 'Day',
  ...(type === 'limit' && { price: limitPrice }),
  units: quantity,
});

/** Whether an answer names another order than the one in `body`. What it leaves out, it does not name. */
function isAnother(body, { stockId, action, order_type: type, units, price }) {
  const isOther = (theirs, ours) => theirs !== null && theirs !== undefined && theirs !== ours;
  return isOther(stockId, body.universal_symbol_id) || isOther(action, body.action) || isOther(type, body.order_type) || isOther(number(units), body.units)
    || (body.price !== undefined && isOther(number(price), body.price)); // a broker may give a market order a limit of its own
}

/**
 * Lets the broker check the order without placing it: its fee, and the cash that would be left. Null is what it does not say.
 * `waiting` is what other purchases may cost. The broker may have counted them already, but the smaller result is the safe one.
 */
async function checkOrder(ctx, accountId, order, stockId, price, waiting = 0) {
  const body = toBody(accountId, order, stockId);
  let answer;
  try {
    answer = await request(ctx, 'POST', '/trade/impact', { body });
  } catch (error) {
    if ([400, 403].includes(error.cause?.status)) throw error;
    logCause(error);
  }
  const { trade, trade_impacts: impacts } = answer ?? {};
  if (!trade) return { fees: null, cashLeft: null, warnings: [NOT_CHECKED] };

  const { universal_symbol_id: answeredId, currency } = trade.symbol ?? {};
  if ((trade.account ?? accountId) !== accountId || (currency?.code ?? 'USD') !== 'USD' || isAnother(body, { ...trade, stockId: answeredId })) {
    throw new BrokerError('REFUSED', 'SnapTrade answered about another order than yours, so this order cannot be sent.');
  }
  // The amounts name their currency by an ID only.
  const inDollars = currency?.id && Array.isArray(impacts) && impacts.find((impact) => impact.currency === currency.id);
  const { estimated_commission, forex_fees, remaining_cash } = inDollars || {};
  const [commission, exchangeFee, cash] = [estimated_commission, forex_fees, remaining_cash].map(number);
  if (order.side === 'buy' && cash !== null && isOver(waiting + roomFor(order, price), cash)) {
    const costs = order.type === 'market' ? 'may cost' : 'costs';
    const others = waiting ? ' and the purchases that are still open' : '';
    const problem = `This order ${costs} more than the cash in this account, which would be at ${money(cash - waiting)} after it${others}.`;
    throw new BrokerError('REFUSED', `${problem} ${noBorrowing(order)}`);
  }
  return {
    fees: commission === null ? null : commission + (exchangeFee ?? 0),
    cashLeft: cash,
    warnings: cash === null ? [] : [`After this order, this account would have about ${money(cash)} in cash.`],
  };
}

/** Every brokerage the reader has connected at SnapTrade, with the reader's own personal key. */
export default {
  id: 'snaptrade',
  name: 'SnapTrade',
  kind: 'keys',
  fields: [
    { name: 'clientId', label: 'Client ID', secret: false },
    { name: 'consumerKey', label: 'Consumer key', secret: true },
  ],
  terms: {
    text: "SnapTrade is a separate company that connects this site to my brokerages. I agree to SnapTrade's End User Terms.",
    url: 'https://snaptrade.com/terms-and-conditions',
  },

  async verify(credentials) {
    try {
      await request({ credentials }, 'GET', '/snapTrade/partners');
    } catch (error) {
      if (!['SIGN_IN_AGAIN', 'REFUSED'].includes(error.code)) throw error;
      throw new BrokerError('REFUSED', 'SnapTrade did not accept these keys. Check the client ID and the consumer key.', { cause: error.cause });
    }
    return { isPaper: false, label: 'SnapTrade' };
  },

  /** `reconnect` is what portalLink takes to repair the connection of an account, or null when that would not help. */
  async listAccounts(ctx) {
    const [partner, connections, accounts] = await Promise.all([
      request(ctx, 'GET', '/snapTrade/partners'),
      request(ctx, 'GET', '/authorizations'),
      request(ctx, 'GET', '/accounts/all'),
    ]);
    const byId = new Map(list(connections).map((connection) => [connection.id, connection]));
    return Promise.all(list(accounts.results).filter(({ kind }) => kind === 'investment').map(async (account) => {
      const connection = byId.get(account.connection_id);
      const institution = cleanText(connection?.brokerage?.display_name) || null;
      const reason = whyNoOrders(partner, connection, account);
      const balances = await read(ctx, account.id, 'balances/v2').catch((error) => {
        logCause(error);
        return null; // the account is still there, with amounts nobody knows
      });
      const currency = balances && currencyOf(balances);
      return {
        id: account.id,
        name: cleanText(account.display_name) || institution,
        institution,
        lastDigits: /\w{1,4}$/.exec(account.masked_account_number ?? '')?.[0] ?? null,
        currency,
        totalValue: number(balances?.net_value?.amount),
        cash: amountIn(currency, balances?.cash),
        buyingPower: amountIn(currency, balances?.buying_power),
        isPaper: account.is_paper === true,
        canTrade: reason === null,
        reason,
        note: balances ? null : 'SnapTrade did not give the cash and value just now. Refresh in a minute.',
        reconnect: connection && canRepair(connection) ? connection.id : null,
      };
    }));
  },

  async listPositions(ctx, accountId) {
    const positions = list((await read(ctx, accountId, 'positions/all')).results);
    const shown = positions.filter(({ instrument }) => SHARES.includes(instrument?.kind) && instrument.symbol);
    const times = (quantity, amount) => (quantity === null || amount === null ? null : quantity * amount);
    const rows = shown.map(({ instrument, units, price: lastKnown, cost_basis: costOfOne, currency }) => {
      const [quantity, price, averageCost] = [units, lastKnown, costOfOne].map(number);
      const [value, cost] = [times(quantity, price), times(quantity, averageCost)];
      const gain = value === null || cost === null ? null : value - cost;
      const isUs = (currency ?? instrument.currency) === 'USD' && isUsListing(instrument); // elsewhere the same ticker can be another company
      return {
        symbol: isUs ? fromBroker(instrument.symbol) : null,
        name: cleanText(instrument.description) || (isUs ? null : cleanText(instrument.symbol)),
        quantity,
        averageCost,
        price,
        value,
        gain,
        gainPercent: gain === null || !cost ? null : (gain / Math.abs(cost)) * 100, // the cost of shares sold short is negative
        currency: currency ?? null,
      };
    });
    return { rows, omitted: positions.length - shown.length };
  },

  async listOrders(ctx, accountId) {
    const placedAt = (order) => Date.parse(order.time_placed) || Number.MAX_VALUE; // one without a time may be new
    return (await recentOrders(ctx, accountId)).toSorted((a, b) => placedAt(b) - placedAt(a)).slice(0, 25).map((order) => {
      const { instrument, action } = order.legs?.[0] ?? {};
      const status = STATUSES[order.status] ?? 'other';
      return {
        id: order.brokerage_order_id,
        symbol: instrument?.symbol ? fromBroker(instrument.symbol) : null,
        side: /^(BUY|SELL)/.exec(action)?.[0].toLowerCase() ?? null, // options have longer words
        quantity: number(order.total_quantity),
        type: order.order_type?.kind ?? null,
        limitPrice: number(order.order_type?.limit_price),
        status,
        filledQuantity: number(order.filled_quantity),
        averagePrice: number(order.execution_price),
        submittedAt: order.time_placed ?? null,
        canCancel: status === 'open' || status === 'partly filled',
      };
    });
  },

  async preview(ctx, accountId, order) {
    const stock = await findStock(ctx, accountId, order.symbol);
    let age = order.side === 'sell' ? await requireShares(ctx, accountId, order) : null;
    const price = await lastPrice(ctx, accountId, stock.id);
    const { fees, cashLeft, warnings } = await checkOrder(ctx, accountId, order, stock.id, price);
    if (order.side === 'buy' && cashLeft === null) age = await requireCash(ctx, accountId, order, price);
    return {
      instrument: {
        symbol: fromBroker(stock.symbol),
        name: cleanText(stock.description),
        exchange: cleanText(stock.exchange?.name) || null,
        currency: stock.currency.code,
      },
      price,
      fees,
      warnings: [DELAYED_PRICE, ...(order.type === 'market' ? [NO_TIME] : []), ...(age ? [age] : []), ...warnings],
      expiresAt: null,
      ref: { universalSymbolId: stock.id },
    };
  },

  /** Asked just before a real order goes out. Gives no price for a sale: the one that comes with the holdings can be hours old. */
  async checkFunds(ctx, accountId, order, { price, fees, ref }) {
    forget(ctx, accountId); // what the preview read may be a minute old
    // Before the holdings and the cash, so that an order that is filled in between counts twice and is not left out.
    const others = await otherOrders(ctx, accountId).catch((error) => {
      throw error.code === 'REFUSED' ? new BrokerError('REFUSED', NO_LIST, { cause: error.cause }) : error;
    });
    if (order.side === 'sell') {
      // Two sales of the same shares, of which one cancels the other, both count. That is on purpose: it can only refuse too much.
      await requireShares(ctx, accountId, order, others.filter((one) => sells(one, order.symbol)));
      return;
    }
    const purchases = others.filter(buys);
    const waiting = sum(purchases.map((one) => costOf(one, one.left, one.limit)));
    if (waiting === null) throw new BrokerError('REFUSED', openPurchaseProblem(await brokerOf(ctx, accountId)));
    const { fees: feeNow, cashLeft } = await checkOrder(ctx, accountId, order, ref.universalSymbolId, price, waiting);
    if (cashLeft === null) await requireCash(ctx, accountId, order, price, { purchases, waiting, fees: feeNow ?? fees ?? 0 });
  },

  async latestPrice(ctx, accountId, { ref }) {
    return lastPrice(ctx, accountId, ref.universalSymbolId);
  },

  async place(ctx, accountId, order, { ref }, orderId) {
    const body = { ...toBody(accountId, order, ref.universalSymbolId), trading_session: 'REGULAR', client_order_id: orderId };
    const answer = await changeOrders(ctx, accountId, '/trade/place', { body, placing: true });
    const { status, brokerage_order_id: brokerOrderId, universal_symbol: stock, action, order_type, total_quantity: units, limit_price: price } = answer;
    if (STATUSES[status] === 'rejected') throw new BrokerError('REFUSED');
    if (!status || !brokerOrderId) throw new BrokerError('UNKNOWN_OUTCOME');
    return {
      status: STATUSES[status] === 'waiting for you' ? 'waiting' : 'sent',
      brokerOrderId,
      url: null,
      message: isAnother(body, { stockId: stock?.id, action, order_type, units, price }) ? MISMATCH : null,
    };
  },

  async cancel(ctx, accountId, orderId) {
    await changeOrders(ctx, accountId, inAccount(accountId, 'trading/cancel'), { body: { brokerage_order_id: orderId } });
  },

  /** A page of SnapTrade, open for a few minutes, where the reader adds a brokerage, or repairs the connection `reconnect`. */
  async portalLink(ctx, { returnUrl, reconnect }) {
    const { redirectURI: url } = await request(ctx, 'POST', '/snapTrade/login', {
      // Else SnapTrade connects a brokerage for viewing only.
      body: { connectionType: 'trade-if-available', customRedirect: returnUrl, ...(reconnect && { reconnect }) },
    });
    if (!/^https:\/\/([\w-]+\.)*snaptrade\.com\//.test(url)) throw new BrokerError('UNREACHABLE', 'SnapTrade did not give a page to open. Please try again.');
    return url;
  },
};
