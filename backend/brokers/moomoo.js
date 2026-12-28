import { brokerAddress } from './address.js';
import { BrokerError, cleanText, logCause, plainText } from './errors.js';
import { money, number } from './numbers.js';
import { isOver, noBorrowing, oldPriceWarning, oldSince, orderValue, roomFor } from './orderRules.js';
import { has, isText, ownPage, refuseOldPrice } from './shared.js';
import { fromBroker, withDot } from './symbols.js';

const API = brokerAddress('https://webapi.moomoo.com');
const HOSTS = ['moomoo.com', 'futunn.com'];
const WAIT_MS = 20_000;
const MINUTE = 60_000;
const US_MARKET = 2;
const SCOPE = 'quote:read trade:read trade:write accid:*';
const TICK = 'Connect moomoo again and tick Market Quote, Trade Query and your account. Tick Trade Execution only if you want to send real orders from this site.';
const ADVICE = { 344: 'Switch on US stocks in the moomoo app first.', 485210003: TICK }; // for errors that the reader can put right

const STATUSES = {
  WAITING_SUBMIT: 'open',
  SUBMITTING: 'open',
  SUBMITTED: 'open',
  FILLED_PART: 'partly filled',
  FILLED_ALL: 'filled',
  CANCELLED_PART: 'cancelled',
  CANCELLED_ALL: 'cancelled',
  FAILED: 'rejected',
};

/** US.BRK.B is BRK-B here. */
const fromCode = (code) => fromBroker(String(code).replace(/^US\./, ''));

/** An answer of another shape is not an empty list. */
function list(value) {
  if (!Array.isArray(value)) throw new BrokerError('UNREACHABLE');
  return value;
}

/** The address of something in an account. The ID may come from the reader's browser, and '..' in an address leads elsewhere. */
function inAccount(accountId, what) {
  if (!/^\d+$/.test(accountId ?? '')) throw new BrokerError('NOT_FOUND', 'This account could not be found.');
  return `/accounts/${accountId}/${what}`;
}

/** moomoo's own reason as a sentence, and what the reader can do about it. */
function reasonOf(text, advice) {
  const reason = cleanText(text);
  return advice ? `${reason.replace(/[^.!?]$/, '$&.')} ${advice}`.trim() : reason;
}

/**
 * Sends a request once. Gives moomoo's answer, which can be an error although the status is 200, and `stop`, which makes a
 * BrokerError of it. `placing` is for what places an order, which may have gone through when there is no clear answer.
 */
async function ask({ credentials }, method, path, { query, body, placing = false } = {}) {
  const unclear = placing ? 'UNKNOWN_OUTCOME' : 'UNREACHABLE';
  let response;
  try {
    response = await fetch(`${API}/api/v1.0${path}${query ? `?${new URLSearchParams(query)}` : ''}`, {
      method,
      headers: { Authorization: `Bearer ${credentials.accessToken}`, ...(body && { 'Content-Type': 'application/json' }) },
      body: JSON.stringify(body),
      redirect: 'error', // following one would send the token, and an order, a second time
      signal: AbortSignal.timeout(WAIT_MS),
    });
  } catch ({ name }) {
    throw new BrokerError(unclear, undefined, { cause: { name } });
  }
  const { status } = response;
  const answer = await response.json().catch(() => null) ?? {};
  // `code` is from the gateway, which has stopped the request before it reached the account. Only after a timeout that is not sure.
  const { code: gateway, s, errcode, ret_code: quoteCode, trace_id: trace } = answer;
  const stop = (kind, message) => {
    const support = isText(trace) && /^\w{1,64}$/.test(trace) ? `, trace ${trace}` : ''; // what moomoo's support asks for
    return new BrokerError(kind, message, { cause: { code: `HTTP ${status}, code ${number(gateway ?? errcode ?? quoteCode) ?? 'none'}${support}` } });
  };
  if (status === 401 || gateway === -12102 || gateway === -12006) throw stop('SIGN_IN_AGAIN');
  if (status === 429 || gateway === -12011) throw stop('RATE_LIMITED');
  if (gateway === -12009) throw stop('REFUSED', `moomoo did not allow this. ${TICK}`);
  if (status >= 500 || gateway === -12301) throw stop(unclear);
  if (status >= 400 && s === undefined && quoteCode === undefined) throw stop('REFUSED');
  return { answer, stop };
}

/** What moomoo says about accounts. */
async function trading(ctx, ...request) {
  const { answer: { s, d, errcode, errmsg }, stop } = await ask(ctx, ...request);
  if (s === 'ok') return d;
  throw s === 'error' ? stop('REFUSED', reasonOf(errmsg, ADVICE[errcode])) : stop('UNREACHABLE');
}

/** What moomoo says about stocks. */
async function quotes(ctx, ...request) {
  const { answer: { ret_code: code, ret_msg: text, data }, stop } = await ask(ctx, ...request);
  if (code === 0) return data ?? {};
  if (code === -11 || code === -13) throw stop('RATE_LIMITED');
  if (typeof code !== 'number' || code === -5) throw stop('UNREACHABLE'); // -5: something went wrong at moomoo
  throw stop('REFUSED', reasonOf(text, code === -9 && TICK));
}

/** Sends an order, or the yes to a question. The outcomes are in the order in which moomoo says to read them. */
async function send(ctx, path, body, ref) {
  const { answer, stop } = await ask(ctx, 'POST', path, { body, placing: true });
  const { s, d, errcode, errmsg, need_order_confirm: asks, confirm_id: confirmId, jump_url: page } = answer;
  if (asks === true) {
    if (!isText(confirmId)) throw stop('UNKNOWN_OUTCOME');
    const question = cleanText(errmsg);
    // The part that is cut off may be what the reader would say yes to.
    if (question !== plainText(errmsg)) throw stop('REFUSED', 'moomoo asked a question that is too long to show here. Nothing was sent. Place this order in the moomoo app.');
    return { status: 'question', question: question || 'moomoo wants you to confirm this order once more, and gave no reason.', ref: { ...ref, confirmId } };
  }
  if (page) {
    const url = ownPage(page, HOSTS); // where the reader finishes the order
    const message = reasonOf(errmsg, url ? null : 'moomoo gave no page that this site can open. Look for this order in the moomoo app.');
    return { status: 'waiting', brokerOrderId: null, url, message: message || null };
  }
  if (s === 'ok' && isText(d?.order_id)) return { status: 'sent', brokerOrderId: d.order_id, url: null };
  if (s === 'error' && !d?.order_id) throw stop('REFUSED', reasonOf(errmsg, ADVICE[errcode]));
  throw stop('UNKNOWN_OUTCOME');
}

/** What moomoo needs to know of an order, to say how much is possible and to place it. */
const termsOf = ({ type, limitPrice }, code) => ({
  code,
  order_type: type.toUpperCase(),
  ...(type === 'limit' && { price: limitPrice.toFixed(limitPrice < 1 ? 4 : 2) }),
  session: 'RTH', // regular hours
});

/** moomoo's own code for a US stock or fund. Never a guess between two. */
async function findCode(ctx, symbol) {
  const { items } = await quotes(ctx, 'GET', '/quote/search-quote', { query: { keyword: withDot(symbol), page_size: 100 } });
  const codes = new Set(list(items)
    .filter(({ code, market, sec_type: type }) => market === 'US' && ['STOCK', 'ETF'].includes(type) && fromCode(code) === symbol)
    .map(({ code }) => code));
  if (codes.size !== 1) throw new BrokerError('NOT_TRADABLE', `moomoo did not find one clear US stock or fund for ${symbol}.`);
  return [...codes][0];
}

async function describe(ctx, code) {
  const { basic_list: stocks } = await quotes(ctx, 'POST', '/quote/stock-basicinfo', { body: { code_list: [code] } });
  const stock = list(stocks).find((one) => one.code === code);
  if (!['STOCK', 'ETF'].includes(stock?.stock_type) || stock.state !== 'NORMAL' || stock.suspension !== false) {
    throw new BrokerError('NOT_TRADABLE', `${fromCode(code)} cannot be traded at moomoo at the moment.`);
  }
  return stock;
}

/**
 * The last price in regular hours. `since` is its time in words when it is old. moomoo's snapshot has the same price with a
 * time that also counts trades before and after regular hours, so an old price looks new there.
 */
async function lastPrice(ctx, code) {
  const { quote_list: quoted } = await quotes(ctx, 'POST', '/quote/stock-quote', { body: { code_list: [code] } });
  const { last_price: last, data_time: updated, open_price: open } = list(quoted).find((one) => one.code === code) ?? {};
  const [price, time] = [last, updated].map(number); // moomoo writes 0 for what it does not know
  // Without a time that can be true, nobody knows how old the price is, so that is no price.
  if (!price || !time || time > Date.now() + MINUTE) return { price: null, since: null };
  return { price, since: oldSince(time), hasOpened: number(open) > 0 };
}

/** Stops a market order at the last close, which moomoo gives until the first trade of the day, or at another old price. */
function requireNewPrice(symbol, { price, since, hasOpened }) {
  if (price && !hasOpened) throw new BrokerError('REFUSED', `${symbol} has not traded today yet, so there is no price for a market order. Use a limit order.`);
  refuseOldPrice(symbol, since);
}

/** What is in an account, in US dollars. Null when moomoo does not say. */
function fundsOf(ctx, accountId) {
  return trading(ctx, 'GET', inAccount(accountId, 'funds'), { query: { currency: 'USD' } }).catch((error) => {
    if (error.code === 'SIGN_IN_AGAIN') throw error;
    logCause(error);
    return null;
  });
}

/** Asks how much this very order could be for. moomoo would lend a margin account money and shares for more. */
async function refuseBorrowing(ctx, accountId, order, code, price) {
  const { symbol, side, quantity } = order;
  const [answer, funds] = await Promise.all([
    trading(ctx, 'GET', inAccount(accountId, 'acctradinginfo'), { query: termsOf(order, code) }),
    side === 'buy' ? fundsOf(ctx, accountId) : null,
  ]);
  // moomoo does not say which currencies max_cash_buy counts, and an account may hold none in US dollars.
  const dollars = number(funds?.us_net_cash_power);
  if (dollars !== null && isOver(orderValue(order, price) + roomFor(order, price), dollars)) {
    throw new BrokerError('REFUSED', `This account does not have enough US dollars for this order. It has ${money(dollars)}. ${noBorrowing(order)} You can change money into US dollars in the moomoo app first.`);
  }
  const most = number(side === 'buy' ? answer?.max_cash_buy : answer?.max_position_sell);
  if (most === null) {
    throw new BrokerError('REFUSED', `moomoo did not say how many shares of ${symbol} this account can trade without borrowing, so this order cannot be sent.`);
  }
  if (quantity <= most) return;
  const whole = Math.max(0, Math.floor(most));
  const shares = `${whole.toLocaleString('en-US')} ${whole === 1 ? 'share' : 'shares'} of ${symbol}`;
  throw new BrokerError('REFUSED', side === 'buy'
    ? `With the cash in this account you can buy at most ${shares}. This site sends no orders with borrowed money.`
    : `You can sell at most ${shares} from this account. This site sells no borrowed shares.`);
}

/** Why an account takes no orders, or null. */
function whyNoOrders({ security_firm: firm }, scope) {
  if (firm === 'FUTUJP') return 'Orders for moomoo Japan accounts are not supported here.'; // they need a sub-account on every order
  const isComplete = ['quote:read', 'trade:read', 'trade:write'].every((right) => has(scope, right));
  return isComplete ? null : `moomoo was connected without everything that orders need. ${TICK}`;
}

export default {
  id: 'moomoo',
  name: 'moomoo',
  kind: 'oauth',
  terms: null,
  beforeSignIn: "On moomoo's page the boxes Trade Query and Trade Execution start unticked, and no account is chosen. Tick Trade Query and your account there, or this site cannot use it. Tick Trade Execution only if you want to send real orders from this site.",
  afterDisconnect: {
    text: "Disconnecting here does not end the access at moomoo. Remove it in moomoo's developer console as well.",
    url: 'https://open.moomoo.com/dashboard',
  },
  oauth: {
    registerUrl: `${API}/oauth2/register`,
    authorizeUrl: `${API}/oauth2/authorize/confirm`,
    tokenUrl: `${API}/oauth2/token`,
    revokeUrl: null,
    registration: {
      client_name: 'PatternGrow',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: SCOPE,
    },
    scope: SCOPE,
    extra: {},
    issuer: null,
    daysUntilSignIn: 14,
    /** Without orders the holdings are still of use, so only an account is needed. */
    granted(stated, asked) {
      const scope = stated ?? asked; // no scope in the answer means the one asked for
      const ok = has(scope, 'trade:read');
      return { ok, problem: ok ? null : `moomoo did not let this site see an account. ${TICK}`, revoke: false };
    },
  },

  async listAccounts(ctx) {
    const { accounts } = await trading(ctx, 'GET', '/accounts/authorized_trd_accs') ?? {};
    const inUs = list(accounts === null ? [] : accounts).filter(({ enable_market: markets }) => Array.isArray(markets) && markets.includes(US_MARKET));
    return Promise.all(inUs.map(async (account) => {
      const id = account.account_id_str; // account_id is a number too large for JavaScript, which would round it
      if (!isText(id) || !/^\d+$/.test(id)) throw new BrokerError('UNREACHABLE');
      const funds = await fundsOf(ctx, id); // without them the account is still there, with amounts nobody knows
      const reason = whyNoOrders(account, ctx.credentials.scope);
      return {
        id,
        name: cleanText(account.display_name) || 'moomoo account',
        institution: 'moomoo',
        lastDigits: /\d{4}$/.exec(account.univs_account_card_number)?.[0] ?? null,
        currency: 'USD',
        totalValue: number(funds?.total_assets), // every currency, in US dollars
        cash: number(funds?.us_cash), // only what is in US dollars
        buyingPower: number(funds?.us_net_cash_power), // without what moomoo would lend
        isPaper: false,
        canTrade: reason === null,
        reason,
        note: funds ? null : 'moomoo did not give the cash and value just now. Refresh in a minute.',
      };
    }));
  },

  async listPositions(ctx, accountId) {
    const positions = list(await trading(ctx, 'GET', inAccount(accountId, 'positions')));
    const shown = positions.filter(({ code, security_type: type }) => /^US\./.test(code) && ['STOCK', 'FUND'].includes(type));
    const rows = shown.map((position) => {
      const ifValid = (name) => (position[`${name}_valid`] === true ? number(position[name]) : null);
      const signed = (amount) => (amount === null || position.position_side !== 'SHORT' ? amount : -Math.abs(amount));
      return {
        symbol: fromCode(position.code),
        name: cleanText(position.stock_name) || null,
        quantity: signed(number(position.qty)),
        averageCost: ifValid('cost_price'),
        price: number(position.nominal_price),
        value: signed(number(position.market_val)),
        gain: ifValid('pl_val'),
        gainPercent: ifValid('pl_ratio'),
        currency: position.currency ?? null,
      };
    });
    return { rows, omitted: positions.length - shown.length };
  },

  /** The open ones, and those that ended in the last 24 hours. */
  async listOrders(ctx, accountId) {
    const { orders } = await trading(ctx, 'GET', inAccount(accountId, 'orders'), { query: { trd_market: 'US', page_size: 25 } }) ?? {};
    return list(orders).map((order) => {
      const status = STATUSES[order.order_status] ?? 'other';
      const type = order.order_type?.toLowerCase() ?? null;
      return {
        id: order.order_id,
        symbol: fromCode(order.code),
        side: /^(BUY|SELL)/.exec(order.side)?.[0].toLowerCase() ?? null,
        quantity: number(order.qty),
        type,
        limitPrice: type === 'market' ? null : number(order.price),
        status,
        filledQuantity: number(order.dealt_qty),
        averagePrice: number(order.dealt_avg_price) || null, // 0 while nothing is filled
        submittedAt: order.create_time ? new Date(order.create_time / 1000).toISOString() : null, // from microseconds
        canCancel: status === 'open' || status === 'partly filled',
      };
    });
  },

  async preview(ctx, accountId, order) {
    const code = await findCode(ctx, order.symbol);
    const [stock, last] = await Promise.all([describe(ctx, code), lastPrice(ctx, code)]);
    const { price, since } = last;
    if (order.type === 'market') requireNewPrice(order.symbol, last);
    await refuseBorrowing(ctx, accountId, order, code, price);
    return {
      // moomoo names no currency: what it lists in the US is in US dollars.
      instrument: { symbol: fromCode(stock.code), name: cleanText(stock.name), exchange: cleanText(stock.exchange), currency: 'USD' },
      price,
      fees: null,
      warnings: ['Fees are not included. moomoo gives them after the order.', ...(since ? [oldPriceWarning(since)] : [])],
      expiresAt: null,
      ref: { code },
    };
  },

  /** Asked just before a real order, or the yes to a question about it, goes out. */
  async checkFunds(ctx, accountId, order, { price, ref }) {
    await refuseBorrowing(ctx, accountId, order, ref.code, price);
  },

  /** Only asked for market orders. */
  async latestPrice(ctx, _accountId, { instrument, ref }) {
    const last = await lastPrice(ctx, ref.code);
    requireNewPrice(instrument.symbol, last);
    return last.price;
  },

  async place(ctx, accountId, order, { ref }, orderId) {
    const body = {
      ...termsOf(order, ref.code),
      qty: String(order.quantity),
      side: order.side.toUpperCase(),
      time_in_force: 'DAY',
      client_request_id: orderId,
    };
    return send(ctx, inAccount(accountId, 'orders'), body, ref);
  },

  async answer(ctx, accountId, ref) {
    return send(ctx, inAccount(accountId, 'order_confirm'), { confirm_id: ref.confirmId }, ref);
  },

  async cancel(ctx, accountId, orderId) {
    if (!/^[\w-]+$/.test(orderId ?? '')) throw new BrokerError('NOT_FOUND');
    // Cancelling needs the exchange that the order itself names, and that is not known before the first look.
    const orders = list(await trading(ctx, 'POST', inAccount(accountId, 'orders/detail'), { body: { exchange: 'US', order_ids: [orderId] } }));
    const { exchange } = orders.find((order) => order.order_id === orderId) ?? {};
    if (!isText(exchange)) throw new BrokerError('NOT_FOUND');
    await trading(ctx, 'DELETE', inAccount(accountId, `orders/${orderId}`), { query: { exchange } });
  },
};
