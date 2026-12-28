import { brokerAddress } from './address.js';
import { BrokerError, cleanText } from './errors.js';
import { number } from './numbers.js';
import { checkCash, checkHeld, oldPriceProblem, oldPriceWarning, oldSince, openPurchaseProblem } from './orderRules.js';
import { fromBroker, withDot } from './symbols.js';

const WAIT_MS = 10_000;
const PRICES = brokerAddress('https://data.alpaca.markets');
const PRACTICE = brokerAddress('https://paper-api.alpaca.markets');
const REAL = brokerAddress('https://api.alpaca.markets');
const api = ({ isPaper }) => (isPaper ? PRACTICE : REAL);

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
 * `since` is then its time in words. Without a time nobody knows how old it is, so that is no price.
 */
async function lastTrade(ctx, symbol) {
  const { trade } = await ask(ctx, `${PRICES}/v2/stocks/${withDot(symbol)}/trades/latest?feed=iex`);
  const price = number(trade?.p);
  const time = Date.parse(trade?.t);
  if (!price || !time) return { price: null, since: null };
  return { price, since: oldSince(time) };
}

function refuseOldPrice({ isPaper }, symbol, since) {
  if (!isPaper && since) throw new BrokerError('REFUSED', oldPriceProblem(symbol, since));
}

/** What an open purchase may still cost, or null when nobody knows. An option costs a hundred times its price, so that is null too. */
function costOf(purchase) {
  const { qty, limit_price, notional, filled_qty, filled_avg_price } = purchase;
  const [shares, limit, amount, filled, paid] = [qty, limit_price, notional, filled_qty, filled_avg_price].map(number);
  if (!['us_equity', 'crypto'].includes(purchase.asset_class) || filled === null) return null;
  if (shares && limit) return limit * (shares - filled);
  return amount && (paid || !filled) ? amount - filled * paid : null;
}

async function costOfOpenPurchases(ctx) {
  const open = await askList(ctx, '/v2/orders?status=open&limit=500');
  const costs = open.filter(({ side }) => side !== 'sell').map(costOf);
  if (costs.includes(null)) throw new BrokerError('REFUSED', openPurchaseProblem('Alpaca'));
  return costs.reduce((sum, cost) => sum + cost, 0);
}

/**
 * With real money, an order may not need shares or money that Alpaca would lend, or that another open order needs.
 * For a sale this gives the price of the shares, or null when Alpaca names none.
 */
async function refuseBorrowing(ctx, order, price) {
  if (ctx.isPaper) return null;
  let problem;
  let priceOfShares = null;
  if (order.side === 'sell') {
    const position = (await askList(ctx, '/v2/positions')).find(({ symbol }) => fromBroker(symbol) === order.symbol);
    const [held, free] = position ? [position.qty, position.qty_available].map(number) : [0, 0];
    // Both, because Alpaca may give the free shares of a short position without a sign.
    problem = checkHeld(order, held, held === null || free === null ? null : Math.min(held, free));
    priceOfShares = number(position?.current_price);
  } else {
    // Before the cash, so that a purchase that is filled in between counts twice and is not left out.
    const waiting = await costOfOpenPurchases(ctx);
    const account = await ask(ctx, `${api(ctx)}/v2/account`);
    const [cash, withoutLoan] = [account.cash, account.non_marginable_buying_power].map(number);
    // Alpaca has taken the open purchases off the second figure already. checkCash takes them off both, so they are put back there first.
    const available = cash === null || withoutLoan === null ? null : Math.min(cash, withoutLoan + waiting);
    problem = checkCash(order, price, available, { waiting });
  }
  if (problem) throw new BrokerError('REFUSED', problem);
  return priceOfShares;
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
      note: null, // the amounts come with the account
    }];
  },

  async listPositions(ctx) {
    const positions = await askList(ctx, '/v2/positions');
    const shown = positions.filter(({ asset_class: kind }) => kind === 'us_equity');
    const rows = shown.map((position) => {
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
    return { rows, omitted: positions.length - shown.length };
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
    const [asset, { price, since }] = await Promise.all([
      ask(ctx, `${api(ctx)}/v2/assets/${withDot(symbol)}`),
      lastTrade(ctx, symbol),
    ]);
    if (!asset.tradable) throw new BrokerError('NOT_TRADABLE', `${symbol} cannot be traded at Alpaca.`);
    if (type === 'market') refuseOldPrice(ctx, symbol, since);
    await refuseBorrowing(ctx, order, price);
    return {
      // Alpaca names no currency: it only has US listings.
      instrument: { symbol: fromBroker(asset.symbol), name: cleanText(asset.name), exchange: cleanText(asset.exchange), currency: 'USD' },
      price,
      fees: null,
      warnings: since ? [oldPriceWarning(since)] : [],
      expiresAt: null,
      ref: {},
    };
  },

  /** Asked just before a real order goes out. */
  async checkFunds(ctx, _accountId, order, { price }) {
    return refuseBorrowing(ctx, order, price);
  },

  /** Only asked for market orders. */
  async latestPrice(ctx, _accountId, { instrument }) {
    const { price, since } = await lastTrade(ctx, instrument.symbol);
    refuseOldPrice(ctx, instrument.symbol, since);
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
