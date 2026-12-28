import { createHash } from 'node:crypto';
import { brokerAddress } from './address.js';
import { BrokerError, cleanText, logCause } from './errors.js';
import { DRAFT_TOOLS, draftsOn, HOLDINGS_TOOLS, listTools, MCP_URL, read, withIbkr } from './ibkrClient.js';
import { number } from './numbers.js';
import { checkCash, checkHeld, DELAYED_PRICE, oldPriceWarning, oldSince } from './orderRules.js';
import { has, isText, ownPage, refuseOldPrice } from './shared.js';
import { fromBroker } from './symbols.js';

// Holdings at Interactive Brokers, and drafts of orders. A draft is no order: the customer opens it there and submits it.
// IBKR documents none of these names and fields. They are what others saw, so whatever looks different is refused.

const OAUTH = brokerAddress('https://api.ibkr.com/oauth2');
const ACCOUNT = 'ibkr'; // the customer chooses one account while connecting, and IBKR gives it no ID
const HOSTS = ['interactivebrokers.com', 'ibkr.com'];
const LIVE_ORDERS = 'mcp.orders.submit'; // the right to send orders without the customer, which is never asked for
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const TWIN_LIFE = 10 * MINUTE;
const CLOCK_BEHIND = 2 * MINUTE; // how far the clock of IBKR may be behind the one of this site
const LIST_WAIT = 3 * SECOND; // a list can be a little behind

const PLACE = 'Orders & Trades, AI Instructions';
const FIND_IT = `Find it at Interactive Brokers under ${PLACE}.`;
const OTHER_MODE = 'This connection was not in Review & Approve mode, so this site has ended it. Connect again and choose Review & Approve.';
const UNKNOWN = `It is not known whether Interactive Brokers saved this draft. Look there under ${PLACE}, before you review the order again.`;

const word = (value) => (isText(value) ? value : null);
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** An answer of another shape is not an empty list. */
function list(value) {
  if (!Array.isArray(value) || value.some((row) => row === null || typeof row !== 'object')) throw new BrokerError('UNREACHABLE');
  return value;
}

function draftScopes() {
  const setting = process.env.IBKR_DRAFT_SCOPES?.trim() || 'mcp.read mcp.write mcp.orders.stage';
  return setting.split(/\s+/).filter((right) => right !== LIVE_ORDERS);
}

/** Why this connection saves no drafts, as far as that is known without asking, or null. */
function whyNoDrafts({ credentials }) {
  if (!draftsOn()) return 'Drafting orders at Interactive Brokers is turned off on this server.';
  const missing = draftScopes().filter((right) => !has(credentials.scope, right));
  if (!missing.length) return null;
  if (missing.some((right) => has(credentials.askedScope, right))) return 'Interactive Brokers did not allow drafts for this connection.';
  return 'Interactive Brokers was connected for viewing only. Connect it again to save drafts.';
}

/** The same address also serves a mode in which orders go out without review. The customer picks the mode, so it is asked for. */
async function requireReview(call) {
  const { flow_type: mode } = await call('get_flow_type');
  if (mode !== 'REVIEW_AND_APPROVE') throw new BrokerError('SIGN_IN_AGAIN', OTHER_MODE, { cause: { code: 'OTHER_MODE' } });
}

// Everything that is sent for a draft, with the words this site uses.
const FIELDS = { contract_id_ex: [], side: ['BUY', 'SELL'], quantity: [], order_type: ['LIMIT', 'MARKET'], limit_price: [], time_in_force: ['DAY'] };

const takesNoInput = ({ required = [] }) => !required.length;
/** Whether a tool that is there takes what this site sends to it. */
const FITS = {
  get_account_positions: takesNoInput,
  get_account_balances: takesNoInput,
  create_order_instruction: ({ properties = {}, required = [] }) => required.every((field) => field in FIELDS)
    && Object.entries(FIELDS).every(([field, words]) => properties[field] && words.every((word) => (properties[field].enum ?? words).includes(word))),
};

/** Those of the tools `names` that the server does not list, or not in the way this site uses them. */
const unusable = (tools, names) => names.filter((name) => {
  const tool = tools.find((one) => one.name === name);
  return !tool || FITS[name]?.(tool.inputSchema) === false;
});

const inOrder = (_key, value) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).toSorted()) : value);

/** For each tool that this site calls, a text that changes when the tool takes or gives something else. */
const hashesOf = (tools) => Object.fromEntries([...new Set([...HOLDINGS_TOOLS, ...DRAFT_TOOLS])].map((name) => {
  const { inputSchema, outputSchema } = tools.find((tool) => tool.name === name) ?? {};
  return [name, createHash('sha256').update(JSON.stringify([inputSchema, outputSchema], inOrder)).digest('base64url')];
}));

/** Why this connection saves no drafts, or null. Asked each time, because IBKR changes its tools without notice. */
async function askWhyNoDrafts(ctx) {
  const reason = whyNoDrafts(ctx);
  if (reason) return reason;
  try {
    const [tools] = await Promise.all([listTools(ctx), read(ctx, requireReview)]);
    const { toolHashes } = ctx.credentials;
    const changed = Object.entries(hashesOf(tools)).filter(([name, hash]) => hash !== toolHashes?.[name]).map(([name]) => name);
    const missing = unusable(tools, DRAFT_TOOLS);
    // One that was as it is when the reader connected has not changed: Interactive Brokers never took drafts from here.
    if (missing.length && !(toolHashes && changed.length)) {
      console.warn('Interactive Brokers does not take drafts from this site. Missing or changed tools:', missing.join(', '));
      return 'Interactive Brokers does not take drafts from this site at the moment.';
    }
    if (!changed.length) return null;
    console.warn('Drafts are off, because these tools of Interactive Brokers are not as they were at the last sign-in:', changed.join(', '));
    return 'Interactive Brokers has changed its tools, so this site saves no drafts until its owner has checked them.';
  } catch (error) {
    if (error.code === 'SIGN_IN_AGAIN') throw error;
    logCause(error);
    return 'This site could not check whether Interactive Brokers takes drafts at the moment. Please try again.';
  }
}

/** The total and the cash in the currency of the account, which only the summary names, as part of the account. */
async function amounts(call) {
  const [{ balances }, { currency }] = await Promise.all([call('get_account_balances'), call('get_account_summary')]);
  const total = list(balances).find((row) => row.currency === 'BASE');
  if (!/^[A-Z]{3}$/.test(currency)) throw new BrokerError('UNREACHABLE', undefined, { cause: { code: 'NO_CURRENCY' } });
  return { currency, totalValue: number(total?.net_liquidation_value), cash: number(total?.cash_balance), note: null };
}

/** The US stock or fund. Never a guess between two. */
async function findStock(call, symbol) {
  const { results } = await call('search_contracts', { query: symbol.replace('-', ' ') }); // IBKR writes BRK B
  const [stock, another] = list(results).filter((row) => fromBroker(row.symbol) === symbol && row.country_code === 'US'
    && Array.isArray(row.sections) && row.sections.some((section) => section?.security_type === 'STK') && Number.isSafeInteger(row.underlying_contract_id));
  if (!stock) throw new BrokerError('NOT_TRADABLE', `Interactive Brokers found no US stock or fund ${symbol}.`);
  if (another) throw new BrokerError('NOT_TRADABLE', `Interactive Brokers found more than one US listing of ${symbol}, so this order cannot be drafted.`);
  return { ...stock, contractId: stock.underlying_contract_id };
}

async function requireSameStock(call, symbol, { contractId }) {
  const stock = await findStock(call, symbol);
  if (stock.contractId !== contractId) {
    throw new BrokerError('REFUSED', `Interactive Brokers now finds something else for ${symbol} than you reviewed. Please review the order again.`);
  }
}

/** The last price. `since` is its time in words when it is old, and `isLive` is false when IBKR may be behind the market. */
async function lastPrice(call, contractId) {
  const ask = () => call('get_price_snapshot', { contract_id: contractId, market_data_names: ['last', 'top_status'] });
  let snapshot = await ask();
  if (!snapshot.last) {
    await pause(SECOND); // the first answer about a stock may come before its price
    snapshot = await ask();
  }
  const [price, time] = [snapshot.last?.price, snapshot.last?.ts].map(number);
  const isLive = snapshot['top-status']?.status === 'REALTIME';
  // Without a time that can be true, nobody knows how old the price is, so that is no price.
  if (!price || !time || time * SECOND > Date.now() + MINUTE) return { price: null, since: null, isLive };
  return { price, since: oldSince(time * SECOND), isLive };
}

/** IBKR lends shares and money to a margin account. The customer can still submit a draft, so one that needs them is not saved. */
async function refuseBorrowing(call, order, price, contractId) {
  let problem;
  if (order.side === 'sell') {
    const { positions } = await call('get_account_positions');
    const held = list(positions).filter((row) => row.contract_id === contractId).map((row) => number(row.position));
    problem = checkHeld(order, held.includes(null) ? null : held.reduce((sum, one) => sum + one, 0));
  } else {
    const { balances } = await call('get_account_balances');
    problem = checkCash(order, price, number(list(balances).find((row) => row.currency === 'USD')?.cash_balance));
  }
  if (problem) throw new BrokerError('REFUSED', problem);
}

async function listDrafts(call) {
  const drafts = list((await call('get_order_instructions')).instructions);
  if (!drafts.every(({ id }) => isText(id))) throw new BrokerError('UNREACHABLE');
  return drafts;
}

/** What `find` gives for the list of drafts, now or a little later. Null when it gives nothing, or the list cannot be read. */
async function lookTwice(call, find) {
  for (const wait of [0, LIST_WAIT]) {
    await pause(wait);
    try {
      const found = find(await listDrafts(call));
      if (found) return found;
    } catch (error) {
      logCause(error);
    }
  }
  return null;
}

const isGone = (call, id) => lookTwice(call, (drafts) => !drafts.some((draft) => draft.id === id));

/** Every field, because IBKR is said to accept a draft that lacks some, and then to choose for itself. */
const toDraft = ({ side, quantity, type, limitPrice }, contractId) => ({
  contract_id_ex: String(contractId),
  side: side.toUpperCase(),
  quantity,
  order_type: type.toUpperCase(),
  ...(type === 'limit' && { limit_price: limitPrice }),
  time_in_force: 'DAY',
});

/** In what a listed draft is not the one that was sent. IBKR may write 265598@SMART for the contract 265598. */
function differences(listed, { contract_id_ex: contract, side, quantity, order_type: type, limit_price: limit = null, time_in_force: duration }) {
  const same = {
    contract: String(listed.contract_id_ex).split('@')[0] === contract,
    side: listed.side === side,
    quantity: number(listed.quantity) === quantity,
    type: listed.order_type === type,
    limit: number(listed.limit_price) === limit,
    duration: listed.tif === duration,
  };
  return Object.keys(same).filter((field) => !same[field]);
}

const isTwin = (listed, draft) => differences(listed, draft).length === 0 && !(Date.now() - Date.parse(listed.creation_time) > TWIN_LIFE);

/** Everything that has to be true before a draft is sent, no later than `sendBefore`. Gives the IDs of the drafts there are, and fails with a clear no. */
async function checkBefore(call, symbol, ref, draft, sendBefore) {
  try {
    await requireReview(call);
    await requireSameStock(call, symbol, ref);
    const before = await listDrafts(call);
    if (before.some((listed) => isTwin(listed, draft))) {
      throw new BrokerError('REFUSED', `The same order was saved as a draft in the last ten minutes, so nothing was saved now. ${FIND_IT}`);
    }
    if (Date.now() > sendBefore) throw new BrokerError('UNREACHABLE', undefined, { cause: { code: 'TOO_SLOW' } });
    return before.map(({ id }) => id);
  } catch (error) {
    if (error.code !== 'UNREACHABLE') throw error;
    throw new BrokerError('REFUSED', 'Interactive Brokers could not be reached, so nothing was saved. Please review the order again.', { cause: error.cause });
  }
}

function drafted(id, url, problem) {
  return { status: 'drafted', brokerOrderId: id, url, message: [problem, !url && FIND_IT].filter(Boolean).join(' ') || null };
}

/** Compares the saved draft with what the reader confirmed. */
async function readBack(call, draft, id, url) {
  const saved = await lookTwice(call, (drafts) => drafts.find((one) => one.id === id));
  if (!saved) return drafted(id, url, 'This draft was saved, but this site could not read it back. Compare it with your order before you submit it.');
  const wrong = differences(saved, draft);
  if (!wrong.length) return drafted(id, url);

  console.warn('Interactive Brokers saved a draft with something else than was sent:', wrong.join(', '));
  let isDeleted = false;
  try {
    await call('delete_order_instruction', { id });
    isDeleted = await isGone(call, id);
  } catch (error) {
    logCause(error);
  }
  if (isDeleted) throw new BrokerError('REFUSED', 'Interactive Brokers saved something else than you confirmed, so this site deleted that draft. Nothing was ordered.');
  const message = `Interactive Brokers saved something else than you confirmed, and this site could not delete it. Reject this draft at Interactive Brokers, under ${PLACE}.`;
  return { status: 'unknown', brokerOrderId: id, url, message };
}

/**
 * Sends the draft, once. It may have been saved, whatever goes wrong, unless IBKR says no and twice lists the drafts there were
 * before, which are `known`, and no new one.
 */
async function save(call, draft, known) {
  const sentAt = Date.now();
  let answer = {};
  let refusal; // what IBKR itself answered, and not a request that failed
  try {
    answer = await call('create_order_instruction', draft);
  } catch (error) {
    logCause(error);
    if (error.cause?.code === 'TOOL_ERROR') refusal = error;
  }
  if (isText(answer.id)) return readBack(call, draft, answer.id, ownPage(answer.url, HOSTS));

  let sameLists = 0;
  const saved = await lookTwice(call, (drafts) => {
    const added = drafts.filter(({ id }) => !known.includes(id));
    if (!added.length && drafts.length === known.length) sameLists += 1; // one that lacks an old draft may lack the new one too
    return added.find((listed) => Date.parse(listed.creation_time) >= sentAt - CLOCK_BEHIND && differences(listed, draft).length === 0);
  });
  if (saved) return drafted(saved.id, null);
  if (refusal && sameLists === 2) {
    const sentence = refusal.message.replace(/[^.!?]$/, '$&.');
    throw new BrokerError('REFUSED', `${sentence} Look at Interactive Brokers under ${PLACE}, before you review the order again.`, { cause: refusal.cause });
  }
  const reason = refusal?.cause.reason;
  return { status: 'unknown', brokerOrderId: null, url: null, message: reason ? `${UNKNOWN} Interactive Brokers answered: ${reason}` : UNKNOWN };
}

export default {
  id: 'ibkr',
  name: 'Interactive Brokers',
  kind: 'oauth',
  terms: null,
  beforeSignIn: 'Connecting here ends the connection of any other AI app to the same Interactive Brokers account. Choose Review & Approve on their page. Interactive Brokers does not offer this in India or Japan.',
  signInProblems: { mode: OTHER_MODE }, // by the result of the sign-in
  oauth: {
    registerUrl: `${OAUTH}/register`,
    authorizeUrl: `${OAUTH}/authorize`,
    tokenUrl: `${OAUTH}/api/v1/token`,
    revokeUrl: `${OAUTH}/api/v1/token/revoke`,
    registration: {
      client_name: 'PatternGrow',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'mcp.read',
    },
    get scope() {
      return draftsOn() ? draftScopes().join(' ') : 'mcp.read';
    },
    extra: { resource: MCP_URL },
    issuer: 'https://api.ibkr.com',
    daysUntilSignIn: null,
    /** Holdings are enough, but nothing may be granted that was not asked for, or go unsaid. */
    granted(stated, asked) {
      const ok = isText(stated) && has(stated, 'mcp.read') && stated.split(' ').every((right) => has(asked, right));
      return { ok, problem: ok ? null : `Interactive Brokers granted ${JSON.stringify(stated)}, and this site asked for "${asked}".`, revoke: true };
    },
    /** Asked with new tokens, before they are stored. Gives what to store with them. */
    async check(credentials) {
      await read({ credentials }, requireReview);
      const tools = await listTools({ credentials });
      const others = tools.map(({ name }) => name).filter((name) => /order/.test(name) && !DRAFT_TOOLS.includes(name));
      if (others.length) console.warn('Interactive Brokers lists tools for orders that this site never calls:', others.join(', '));
      const missing = unusable(tools, ['get_account_positions', 'get_account_balances']);
      if (missing.length) {
        throw new BrokerError('REFUSED', 'Interactive Brokers does not show holdings to this site at the moment.', {
          cause: { code: `missing or changed tools: ${missing.join(', ')}` },
        });
      }
      const askedScope = this.scope;
      const refused = askedScope.split(' ').filter((right) => !has(credentials.scope, right));
      if (refused.length) console.warn('Interactive Brokers did not grant all that this site asked for. Missing:', refused.join(', '));
      return { askedScope, toolHashes: hashesOf(tools) };
    },
  },

  async listAccounts(ctx) {
    const [known, reason] = await Promise.all([
      read(ctx, amounts).catch((error) => {
        if (error.code === 'SIGN_IN_AGAIN') throw error;
        logCause(error);
        // The account is still there, with amounts nobody knows.
        return { currency: null, totalValue: null, cash: null, note: 'Interactive Brokers did not give the cash and value just now. Refresh in a minute.' };
      }),
      askWhyNoDrafts(ctx),
    ]);
    return [{
      id: ACCOUNT,
      name: 'Interactive Brokers account',
      institution: 'Interactive Brokers',
      lastDigits: null,
      ...known,
      buyingPower: null, // IBKR's own figure has what it would lend
      isPaper: false, // IBKR does not say when it is
      canTrade: reason === null,
      reason,
    }];
  },

  async listPositions(ctx) {
    return read(ctx, async (call) => {
      const positions = list((await call('get_account_positions')).positions);
      if (!positions.length) {
        const balances = list((await call('get_account_balances')).balances);
        const total = balances.find((row) => row.currency === 'BASE');
        if (number(total?.stock_market_value) !== 0 || balances.some((row) => number(row.stock_market_value))) {
          throw new BrokerError('UNREACHABLE', 'Interactive Brokers gave an empty list, but its balances do not confirm that this account holds nothing. Please try again.');
        }
      }
      const shown = positions.filter((row) => row.asset_class === 'STK'); // funds too
      const rows = shown.map((row) => {
        const [quantity, averageCost, gain] = [row.position, row.average_price, row.unrealized_pnl].map(number);
        const cost = quantity === null || averageCost === null ? null : Math.abs(quantity * averageCost);
        // IBKR names no exchange, and T is AT&T in New York but Telus in Toronto. So only a US dollar row gets a symbol of this site.
        // A fund that trades in US dollars in London still gets one: nothing in this answer tells it apart.
        const hasSymbol = row.currency === 'USD' && isText(row.contract_description);
        return {
          symbol: hasSymbol ? fromBroker(row.contract_description) : null,
          name: hasSymbol ? null : cleanText(row.contract_description) || null,
          quantity,
          averageCost,
          price: number(row.market_price),
          value: number(row.market_value),
          gain,
          gainPercent: gain === null || !cost ? null : (gain / cost) * 100,
          currency: word(row.currency),
        };
      });
      return { rows, omitted: positions.length - shown.length };
    });
  },

  /** The drafts. IBKR does not say which order one became, so that is only seen there. */
  async listOrders(ctx) {
    if (whyNoDrafts(ctx)) return [];
    const drafts = await read(ctx, listDrafts);
    const savedAt = (draft) => Date.parse(draft.creation_time) || 0;
    return drafts.toSorted((a, b) => savedAt(b) - savedAt(a)).slice(0, 25).map((draft) => ({
      id: draft.id,
      symbol: isText(draft.symbol) ? fromBroker(draft.symbol) : null,
      side: word(draft.side)?.toLowerCase() ?? null,
      quantity: number(draft.quantity),
      type: word(draft.order_type)?.toLowerCase() ?? null,
      limitPrice: number(draft.limit_price),
      status: 'waiting for you',
      filledQuantity: 0,
      averagePrice: null,
      submittedAt: savedAt(draft) ? draft.creation_time : null,
      canCancel: true,
    }));
  },

  async preview(ctx, _accountId, order) {
    return read(ctx, async (call) => {
      const stock = await findStock(call, order.symbol);
      const { price, since, isLive } = await lastPrice(call, stock.contractId);
      if (order.type === 'market') refuseOldPrice(order.symbol, since);
      await refuseBorrowing(call, order, price, stock.contractId);
      return {
        // IBKR names no currency: what it lists in the US is in US dollars.
        instrument: { symbol: fromBroker(stock.symbol), name: cleanText(stock.description), exchange: cleanText(stock.exchange), currency: 'USD' },
        price,
        fees: null,
        warnings: [...(since ? [oldPriceWarning(since)] : []), ...(isLive ? [] : [DELAYED_PRICE])],
        expiresAt: null,
        ref: { contractId: stock.contractId },
      };
    });
  },

  /** Asked just before a draft is saved. */
  async checkFunds(ctx, _accountId, order, { price, ref }) {
    await read(ctx, (call) => refuseBorrowing(call, order, price, ref.contractId));
  },

  /** Only asked for market orders. */
  async latestPrice(ctx, _accountId, { instrument: { symbol }, ref }) {
    return read(ctx, async (call) => {
      await requireSameStock(call, symbol, ref);
      const { price, since } = await lastPrice(call, ref.contractId);
      refuseOldPrice(symbol, since);
      return price;
    });
  },

  async place(ctx, _accountId, order, { ref }, _orderId, sendBefore) {
    const draft = toDraft(order, ref.contractId);
    return withIbkr(ctx, async (call) => save(call, draft, await checkBefore(call, order.symbol, ref, draft, sendBefore)));
  },

  async cancel(ctx, _accountId, draftId) {
    await withIbkr(ctx, async (call) => {
      await call('delete_order_instruction', { id: draftId });
      if (await isGone(call, draftId)) return;
      throw new BrokerError('UNREACHABLE', `Interactive Brokers did not confirm that this draft is gone. Look there under ${PLACE}, and reject it if it is still there.`);
    });
  },
};
