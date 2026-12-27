import { createRequestCache } from '../utils/requestCache.js';
import { BrokerError, cleanText, logCause } from './errors.js';
import { money, number } from './numbers.js';
import { checkCash, checkHeld } from './orderRules.js';
import { snaptradeClient } from './snaptradeClient.js';
import { fromBroker, withDot } from './symbols.js';

const MINUTE = 60_000;
const DELAYED = 'This price may be delayed.'; // SnapTrade gives no time with a price
const NOT_CHECKED = "SnapTrade could not check this order with your broker. The value is this site's own estimate.";
const MISMATCH = "Your broker's answer does not match what you confirmed. Check this order in your broker's app now.";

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

const amountIn = (currency, amounts) => number(amounts?.find((one) => one.currency === currency)?.amount);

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
  if (connection?.disabled !== false) return 'This brokerage has to be connected again.';
  if (!partner.allowed_brokerages?.some((one) => one.slug === slug)) return 'Your SnapTrade key cannot place orders at this brokerage.';
  if (connection.type !== 'trade') return 'This brokerage was connected for viewing only.';
  if (allowsTrading !== true) return 'SnapTrade can only view accounts at this brokerage.';
  if ((account.status ?? 'open') !== 'open') return 'This account is closed or not available.';
  return null;
}

/** Whether connecting again would help: the connection is broken, or was made for viewing where orders are possible. */
const canRepair = ({ disabled, type, brokerage }) => disabled !== false || (type !== 'trade' && brokerage?.allows_trading === true);

/** The stock or fund, as SnapTrade describes it. Never a guess between two. */
async function findStock(ctx, accountId, symbol) {
  const options = { body: { substring: withDot(symbol) } };
  let rows = list(await request(ctx, 'POST', inAccount(accountId, 'symbols'), options));
  if (!rows.length) rows = list(await request(ctx, 'POST', '/symbols', options)); // for some brokerages the first may know no stocks at all
  const [stock, another] = rows.filter((row) => row.id && fromBroker(row.symbol) === symbol
    && row.currency?.code === 'USD' && ['cs', 'et', 'ad'].includes(row.type?.code)); // common stock, fund, depositary receipt
  if (!stock) throw new BrokerError('NOT_TRADABLE', `SnapTrade found no US stock or fund ${symbol} in US dollars for this account.`);
  if (another) throw new BrokerError('NOT_TRADABLE', `SnapTrade found more than one ${symbol}, so this order cannot be sent.`);
  return stock;
}

/** How much of a stock an account holds. Other kinds can have the same ticker, such as a contract on its price. */
async function unitsHeld(ctx, accountId, symbol) {
  const units = list((await read(ctx, accountId, 'positions/all')).results)
    .filter(({ instrument }) => ['stock', 'etf', 'adr'].includes(instrument?.kind) && fromBroker(instrument.symbol) === symbol)
    .map((position) => number(position.units));
  return units.includes(null) ? null : units.reduce((sum, one) => sum + one, 0);
}

async function requireShares(ctx, accountId, order) {
  const problem = checkHeld(order, await unitsHeld(ctx, accountId, order.symbol));
  if (problem) throw new BrokerError('REFUSED', problem);
}

/** For when checkOrder does not know how much cash would be left. */
async function requireCash(ctx, accountId, order, price) {
  const { cash } = await read(ctx, accountId, 'balances/v2');
  const problem = checkCash(order, price, amountIn('USD', cash));
  if (problem) throw new BrokerError('REFUSED', problem);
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
function isAnother(body, { stockId, action, units, price }) {
  const isOther = (theirs, ours) => theirs !== null && theirs !== undefined && theirs !== ours;
  return isOther(stockId, body.universal_symbol_id) || isOther(action, body.action) || isOther(number(units), body.units)
    || (body.price !== undefined && isOther(number(price), body.price)); // a broker may give a market order a limit of its own
}

/** Lets the broker check the order without placing it: its fee, and the cash that would be left. Null is what it does not say. */
async function checkOrder(ctx, body) {
  let answer;
  try {
    answer = await request(ctx, 'POST', '/trade/impact', { body });
  } catch (error) {
    if ([400, 403].includes(error.cause?.status)) throw error;
    logCause(error);
  }
  const { trade, trade_impacts: impacts } = answer ?? {};
  if (!trade) return { fees: null, cashLeft: null, warnings: [NOT_CHECKED] };

  const { universal_symbol_id: stockId, currency } = trade.symbol ?? {};
  if ((trade.account ?? body.account_id) !== body.account_id || (currency?.code ?? 'USD') !== 'USD' || isAnother(body, { ...trade, stockId })) {
    throw new BrokerError('REFUSED', 'SnapTrade answered about another order than yours, so this order cannot be sent.');
  }
  // The amounts name their currency by an ID only.
  const inDollars = currency?.id && Array.isArray(impacts) && impacts.find((impact) => impact.currency === currency.id);
  const { estimated_commission, forex_fees, remaining_cash } = inDollars || {};
  const [commission, exchangeFee, cash] = [estimated_commission, forex_fees, remaining_cash].map(number);
  if (body.action === 'BUY' && cash < 0) {
    const problem = `This order costs more than the cash in this account, which would be at ${money(cash)} after it.`;
    throw new BrokerError('REFUSED', `${problem} This site sends no orders with borrowed money.`);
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
        return {}; // the account is still there, with amounts nobody knows
      });
      const currency = balances.net_value?.currency ?? null;
      return {
        id: account.id,
        name: cleanText(account.display_name) || institution,
        institution,
        lastDigits: /\w{1,4}$/.exec(account.masked_account_number ?? '')?.[0] ?? null,
        currency,
        totalValue: number(balances.net_value?.amount),
        cash: amountIn(currency, balances.cash),
        buyingPower: amountIn(currency, balances.buying_power),
        isPaper: account.is_paper === true,
        canTrade: reason === null,
        reason,
        reconnect: connection && canRepair(connection) ? connection.id : null,
      };
    }));
  },

  async listPositions(ctx, accountId) {
    const positions = list((await read(ctx, accountId, 'positions/all')).results);
    const shown = positions.filter(({ instrument }) => ['stock', 'etf'].includes(instrument?.kind) && instrument.symbol);
    const times = (quantity, amount) => (quantity === null || amount === null ? null : quantity * amount);
    const rows = shown.map(({ instrument, units, price: lastKnown, cost_basis: costOfOne, currency }) => {
      const [quantity, price, averageCost] = [units, lastKnown, costOfOne].map(number);
      const [value, cost] = [times(quantity, price), times(quantity, averageCost)];
      const gain = value === null || cost === null ? null : value - cost;
      return {
        symbol: fromBroker(instrument.symbol),
        name: cleanText(instrument.description) || null,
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

  /** Those of the last 24 hours, because only that list comes straight from the broker. The others can be a day old. */
  async listOrders(ctx, accountId) {
    const { results } = await request(ctx, 'GET', inAccount(accountId, 'orders/recent'), { query: { only_executed: false } });
    const placedAt = (order) => Date.parse(order.time_placed) || Number.MAX_VALUE; // one without a time may be new
    return list(results).toSorted((a, b) => placedAt(b) - placedAt(a)).slice(0, 25).map((order) => {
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
    if (order.side === 'sell') await requireShares(ctx, accountId, order);
    const [price, { fees, cashLeft, warnings }] = await Promise.all([
      lastPrice(ctx, accountId, stock.id),
      checkOrder(ctx, toBody(accountId, order, stock.id)),
    ]);
    if (order.side === 'buy' && cashLeft === null) await requireCash(ctx, accountId, order, price);
    return {
      instrument: {
        symbol: fromBroker(stock.symbol),
        name: cleanText(stock.description),
        exchange: cleanText(stock.exchange?.name) || null,
        currency: stock.currency.code,
      },
      price,
      fees,
      warnings: [DELAYED, ...warnings],
      expiresAt: null,
      ref: { universalSymbolId: stock.id },
    };
  },

  /** Asked just before a real order goes out. */
  async checkFunds(ctx, accountId, order, { price, ref }) {
    forget(ctx, accountId); // what the preview read may be a minute old
    if (order.side === 'sell') return requireShares(ctx, accountId, order);
    const { cashLeft } = await checkOrder(ctx, toBody(accountId, order, ref.universalSymbolId));
    if (cashLeft === null) await requireCash(ctx, accountId, order, price);
  },

  async latestPrice(ctx, accountId, { ref }) {
    return lastPrice(ctx, accountId, ref.universalSymbolId);
  },

  async place(ctx, accountId, order, { ref }, orderId) {
    const body = { ...toBody(accountId, order, ref.universalSymbolId), trading_session: 'REGULAR', client_order_id: orderId };
    const answer = await changeOrders(ctx, accountId, '/trade/place', { body, placing: true });
    const { status, brokerage_order_id: brokerOrderId, universal_symbol: stock, action, total_quantity: units, limit_price: price } = answer;
    if (STATUSES[status] === 'rejected') throw new BrokerError('REFUSED');
    if (!status || !brokerOrderId) throw new BrokerError('UNKNOWN_OUTCOME');
    return {
      status: STATUSES[status] === 'waiting for you' ? 'waiting' : 'sent',
      brokerOrderId,
      url: null,
      message: isAnother(body, { stockId: stock?.id, action, units, price }) ? MISMATCH : null,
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
