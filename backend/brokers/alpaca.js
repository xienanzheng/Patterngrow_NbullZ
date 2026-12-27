import { BrokerError, cleanText } from './errors.js';
import { number } from './numbers.js';
import { checkCash, checkHeld } from './orderRules.js';
import { fromBroker, withDot } from './symbols.js';

const WAIT_MS = 10_000;
const PRICE_LIFE = 5 * 60_000;
const PRICES = 'https://data.alpaca.markets';
const api = ({ isPaper }) => (isPaper ? 'https://paper-api.alpaca.markets' : 'https://api.alpaca.markets');

// Alpaca's own words for the state of an order. The others are rare, and 'other' here.
const STATUSES = {
  new: 'open',
  accepted: 'open',
  pending_new: 'open',
  accepted_for_bidding: 'open',
  held: 'open',
  partially_filled: 'partly filled',
  filled: 'filled',
  canceled: 'cancelled',
  rejected: 'rejected',
  expired: 'expired',
};

/** Written out, because Alpaca does not read 1e-7. */
const decimal = (value) => value.toFixed(9).replace(/\.?0+$/, '');
const newYorkTime = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' });
const accountName = ({ isPaper }) => (isPaper ? 'Practice account' : 'Real account');

/** Alpaca's answer. `unclear` is what no clear answer means: for an order that is not the same as a no. */
async function ask({ credentials }, url, { method = 'GET', body, unclear = 'UNREACHABLE' } = {}) {
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        'APCA-API-KEY-ID': credentials.keyId,
        'APCA-API-SECRET-KEY': credentials.secretKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      redirect: 'error', // following one would send the keys, and an order, a second time
      signal: AbortSignal.timeout(WAIT_MS),
    });
  } catch (error) {
    console.warn('No answer from Alpaca:', error.name);
    throw new BrokerError(unclear);
  }
  const { status, ok } = response;
  if (method === 'DELETE' && ok) return null; // has no body
  const answer = await response.json().catch(() => null);
  if (status === 401) throw new BrokerError('SIGN_IN_AGAIN');
  if (status === 429) throw new BrokerError('RATE_LIMITED');
  // Each order has a new ID, so when Alpaca knows it already, this very order has arrived before.
  if (/client_order_id/.test(answer?.message)) throw new BrokerError(unclear);
  if (status >= 400 && status < 500) throw new BrokerError('REFUSED', cleanText(answer?.message));
  if (!ok || answer === null) throw new BrokerError(unclear);
  return answer;
}

async function askList(ctx, path) {
  const list = await ask(ctx, `${api(ctx)}${path}`);
  if (!Array.isArray(list)) throw new BrokerError('UNREACHABLE');
  return list;
}

/**
 * The last trade on one exchange, which can be hours old: at night, or when the stock rarely trades there.
 * `oldSince` is then its time in words. Without a time nobody knows how old it is, so that is no price.
 */
async function lastTrade(ctx, symbol) {
  const { trade } = await ask(ctx, `${PRICES}/v2/stocks/${withDot(symbol)}/trades/latest?feed=iex`);
  const price = number(trade?.p);
  const time = Date.parse(trade?.t);
  if (!price || !time) return { price: null, oldSince: null };
  return { price, oldSince: Date.now() - time > PRICE_LIFE ? newYorkTime.format(time) : null };
}

/** With real money, a market order at an old price may cost anything. */
function refuseOldPrice({ isPaper }, symbol, oldSince) {
  if (isPaper || !oldSince) return;
  throw new BrokerError('REFUSED', `The last price for ${symbol} is from ${oldSince} in New York. That is too old for a market order. Use a limit order.`);
}

/** With real money, an order may not need shares or money that Alpaca would lend. */
async function refuseBorrowing(ctx, order, price) {
  if (ctx.isPaper) return;
  let problem;
  if (order.side === 'sell') {
    const position = (await askList(ctx, '/v2/positions')).find(({ symbol }) => fromBroker(symbol) === order.symbol);
    problem = checkHeld(order, position ? number(position.qty) : 0);
  } else {
    const { cash } = await ask(ctx, `${api(ctx)}/v2/account`);
    problem = checkCash(order, price, number(cash));
  }
  if (problem) throw new BrokerError('REFUSED', problem);
}

/** A pair of keys opens one account, so `accountId` is only for the brokers that have several. */
export default {
  id: 'alpaca',
  name: 'Alpaca',
  kind: 'keys',
  fields: [
    { name: 'keyId', label: 'Key ID', secret: false },
    { name: 'secretKey', label: 'Secret key', secret: true },
  ],
  terms: null,

  /** Paper and live keys look alike, and each only works at its own address. */
  async verify(credentials) {
    for (const isPaper of [true, false]) {
      try {
        await ask({ credentials }, `${api({ isPaper })}/v2/account`);
        return { isPaper, label: accountName({ isPaper }) };
      } catch (error) {
        if (!['SIGN_IN_AGAIN', 'REFUSED'].includes(error.code)) throw error;
      }
    }
    throw new BrokerError('REFUSED', 'Alpaca did not accept these keys. Check the key ID and the secret key.');
  },

  async listAccounts(ctx) {
    const account = await ask(ctx, `${api(ctx)}/v2/account`);
    const canTrade = account.status === 'ACTIVE' && !account.trading_blocked && !account.account_blocked && !account.trade_suspended_by_user;
    return [{
      id: account.id,
      name: accountName(ctx),
      institution: 'Alpaca',
      lastDigits: account.account_number?.slice(-4) ?? null,
      currency: account.currency ?? null,
      totalValue: number(account.equity),
      cash: number(account.cash),
      buyingPower: number(account.buying_power),
      isPaper: ctx.isPaper,
      canTrade,
      reason: canTrade ? null : 'Alpaca does not allow orders in this account at the moment.',
    }];
  },

  async listPositions(ctx) {
    const positions = await askList(ctx, '/v2/positions');
    const rows = positions.map((position) => {
      const gainShare = number(position.unrealized_plpc); // 0.025 is 2.5%
      return {
        symbol: fromBroker(position.symbol),
        name: null,
        quantity: number(position.qty),
        averageCost: number(position.avg_entry_price),
        price: number(position.current_price),
        value: number(position.market_value),
        gain: number(position.unrealized_pl),
        gainPercent: gainShare === null ? null : gainShare * 100,
        currency: 'USD',
      };
    });
    return { rows, omitted: 0 };
  },

  async listOrders(ctx) {
    const orders = await askList(ctx, '/v2/orders?status=all&limit=25&direction=desc');
    return orders.map((order) => {
      const status = STATUSES[order.status] ?? 'other';
      return {
        id: order.id,
        symbol: fromBroker(order.symbol),
        side: order.side,
        quantity: number(order.qty),
        type: order.type,
        limitPrice: number(order.limit_price),
        status,
        filledQuantity: number(order.filled_qty),
        averagePrice: number(order.filled_avg_price),
        submittedAt: order.submitted_at,
        canCancel: status === 'open' || status === 'partly filled',
      };
    });
  },

  async preview(ctx, _accountId, order) {
    const { symbol, type } = order;
    const [asset, { price, oldSince }] = await Promise.all([
      ask(ctx, `${api(ctx)}/v2/assets/${withDot(symbol)}`),
      lastTrade(ctx, symbol),
    ]);
    if (!asset.tradable) throw new BrokerError('NOT_TRADABLE', `${symbol} cannot be traded at Alpaca.`);
    if (type === 'market') refuseOldPrice(ctx, symbol, oldSince);
    await refuseBorrowing(ctx, order, price);
    return {
      // Alpaca names no currency: it only has US listings.
      instrument: { symbol: fromBroker(asset.symbol), name: cleanText(asset.name), exchange: cleanText(asset.exchange), currency: 'USD' },
      price,
      fees: null,
      warnings: oldSince ? [`This price is from ${oldSince} in New York. The stock may cost more or less now.`] : [],
      expiresAt: null,
      ref: {},
    };
  },

  /** Only asked for market orders. */
  async latestPrice(ctx, _accountId, { instrument }) {
    const { price, oldSince } = await lastTrade(ctx, instrument.symbol);
    refuseOldPrice(ctx, instrument.symbol, oldSince);
    return price;
  },

  async place(ctx, _accountId, { symbol, side, quantity, type, limitPrice }, _preview, orderId) {
    const { id } = await ask(ctx, `${api(ctx)}/v2/orders`, {
      method: 'POST',
      unclear: 'UNKNOWN_OUTCOME',
      body: {
        symbol: withDot(symbol),
        side,
        qty: decimal(quantity),
        type,
        ...(type === 'limit' && { limit_price: decimal(limitPrice) }),
        time_in_force: 'day',
        extended_hours: false,
        client_order_id: orderId,
      },
    });
    if (!id) throw new BrokerError('UNKNOWN_OUTCOME');
    return { status: 'sent', brokerOrderId: id, url: null };
  },

  async cancel(ctx, _accountId, orderId) {
    // DELETE without an ID cancels every order, and '.' or '..' in an address is none.
    if (!/^[\w-]+$/.test(orderId ?? '')) throw new BrokerError('NOT_FOUND');
    await ask(ctx, `${api(ctx)}/v2/orders/${orderId}`, { method: 'DELETE' });
  },
};
