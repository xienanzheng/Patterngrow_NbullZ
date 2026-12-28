import { createHash, createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { TOOLS } from '../tests/ibkrServer.js';

// Practice brokers for this computer: stand-ins for Alpaca, SnapTrade, moomoo and the server of Interactive Brokers, with
// made-up accounts. With BROKER_TEST_SERVER the site asks them and not the real ones, see docs/broker-setup.md. A path starts
// with the host that the site would have asked. The answers have what this site reads, in the shape that the brokers describe.

const PORT = 4010;
const SECRET = 'practice-secret';
export const KEYS = {
  alpacaPaper: { keyId: 'practice-paper', secretKey: SECRET },
  alpacaLive: { keyId: 'practice-real', secretKey: SECRET },
  snaptrade: { clientId: 'practice-client', consumerKey: SECRET },
};

// Every account holds ten AAPL and some cash, and every stock costs the same. No order is ever filled, so each can be cancelled.
const [HELD, COST, PRICE, CASH] = [10, 80, 100, 5000];
const [VALUE, GAIN] = [HELD * PRICE, HELD * (PRICE - COST)];
const EXCHANGE = 'Practice exchange';
const nameOf = (symbol) => `Practice stock ${symbol}`;
const isDotted = (symbol) => /^[A-Z]{1,5}(\.[A-Z])?$/.test(symbol);

// Four tickers cause trouble, at each broker in its own way: LOST, SLOW, NOPE and ASKS.
const SLOW_MS = 30_000; // longer than the site waits for any broker
const NO = 'This practice broker refuses every order for this stock.';
const QUESTION = 'This is a practice question. Do you want to continue?';

/** The orders at one broker. `orders` has those of all brokers, in the order in which they arrived, and `placings` every request to place one. */
const bookOf = ({ orders, placings }, broker) => ({
  newestFirst: () => orders.filter((one) => one.broker === broker).reverse(),
  /** Before anything else, so that a request that is refused or asked about counts as well. */
  arrived: (body) => placings.push({ broker, ...body }),
  /** Every order that arrives is taken, also one that has arrived before. So an order that the site sends twice counts twice. */
  async take(order, res) {
    const taken = { id: randomUUID(), broker, ...order, isOpen: true, at: new Date() };
    orders.push(taken);
    console.log(`Order ${orders.length}: ${order.side} ${order.quantity} ${order.symbol} at ${broker}`);
    if (/\bLOST$/.test(order.symbol)) res.destroy();
    if (/\bSLOW$/.test(order.symbol)) await pause(SLOW_MS, null, { ref: false });
    return taken;
  },
  /** False when there is no such open order. */
  cancel(id) {
    const order = orders.find((one) => one.broker === broker && one.id === id && one.isOpen);
    if (order) order.isOpen = false;
    return Boolean(order);
  },
  /** How many AAPL are in no open sale. */
  free: () => orders.filter((one) => one.broker === broker && one.isOpen && one.side === 'sell').reduce((left, { quantity }) => left - quantity, HELD),
});

function alpaca(book, { keyId, secretKey }) {
  const toOrder = ({ id, symbol, side, quantity, type, limitPrice, isOpen, at }) => ({
    id, symbol, side, qty: String(quantity), type, limit_price: limitPrice, status: isOpen ? 'new' : 'canceled', filled_qty: '0', filled_avg_price: null,
    asset_class: 'us_equity', submitted_at: at,
  });
  const router = express.Router();
  router.use((req, res, next) => {
    if (req.get('APCA-API-KEY-ID') === keyId && req.get('APCA-API-SECRET-KEY') === secretKey) return next();
    return res.status(401).json({ message: 'unauthorized.' });
  });
  router.get('/account', (_req, res) => res.json({
    id: keyId, account_number: 'PRACTICE1234', status: 'ACTIVE', currency: 'USD', equity: String(CASH + VALUE), cash: String(CASH), buying_power: String(CASH),
    non_marginable_buying_power: String(CASH),
  }));
  router.get('/positions', (_req, res) => res.json([{
    symbol: 'AAPL', asset_class: 'us_equity', qty: String(HELD), qty_available: String(book.free()), avg_entry_price: String(COST), current_price: String(PRICE), market_value: String(VALUE),
    unrealized_pl: String(GAIN), unrealized_plpc: String(GAIN / (HELD * COST)),
  }]));
  router.get('/assets/:symbol', ({ params: { symbol } }, res) => {
    if (!isDotted(symbol)) return res.status(404).json({ message: `asset not found for ${symbol}` });
    return res.json({ symbol, name: nameOf(symbol), exchange: EXCHANGE, tradable: true });
  });
  router.get('/orders', (req, res) => res.json(book.newestFirst().filter(({ isOpen }) => isOpen || req.query.status !== 'open').map(toOrder)));
  router.post('/orders', async (req, res) => {
    book.arrived(req.body);
    const { symbol, side, qty, type, limit_price: limit = null } = req.body;
    if (symbol === 'NOPE') return res.status(403).json({ message: NO });
    return res.json(toOrder(await book.take({ symbol, side, quantity: Number(qty), type, limitPrice: limit && Number(limit) }, res)));
  });
  router.delete('/orders/:id', (req, res) => res.status(book.cancel(req.params.id) ? 204 : 422).json({ message: 'order is not cancelable' }));
  return router;
}

const alpacaPrices = express.Router()
  .get('/v2/stocks/:symbol/trades/latest', (_req, res) => res.json({ trade: { p: PRICE, t: new Date() } }));

const inOrder = (_key, value) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).toSorted()) : value);

function snaptrade(book, { clientId, consumerKey }) {
  const [ACCOUNT, CONNECTION, BROKERAGE, DOLLAR] = ['practice-account', 'practice-connection', 'PRACTICE', 'practice-dollar'];
  const freshness = () => ({ as_of: new Date() });
  const statusOf = ({ symbol, isOpen }) => (isOpen ? (symbol === 'ASKS' ? 'AWAITING_USER_APPROVAL' : 'PENDING') : 'CANCELED');
  const router = express.Router();
  router.use((req, res, next) => {
    const content = Object.keys(req.body).length ? req.body : null;
    const signed = JSON.stringify({ content, path: req.path, query: req.originalUrl.split('?')[1] }, inOrder);
    const isRight = req.query.clientId === clientId && req.get('Signature') === createHmac('sha256', consumerKey).update(signed).digest('base64');
    return isRight ? next() : res.status(401).json({ detail: 'Unable to verify signature sent', code: 1076 });
  });
  router.get('/snapTrade/partners', (_req, res) => res.json({ can_access_trades: true, allowed_brokerages: [{ slug: BROKERAGE }] }));
  router.post('/snapTrade/login', (_req, res) => res.status(403).json({ detail: 'The practice brokers have no page for this. One brokerage is connected already.' }));
  router.get('/authorizations', (_req, res) => res.json([
    { id: CONNECTION, type: 'trade', disabled: false, brokerage: { slug: BROKERAGE, display_name: 'Practice brokerage', allows_trading: true } },
  ]));
  router.get('/accounts/all', (_req, res) => res.json({
    results: [{ kind: 'investment', id: ACCOUNT, connection_id: CONNECTION, status: 'open', display_name: 'Individual', masked_account_number: '****1234', is_paper: false }],
  }));
  router.get('/accounts/:account/balances/v2', (_req, res) => res.json({
    net_value: { amount: String(CASH + VALUE), currency: 'USD' }, cash: [{ currency: 'USD', amount: String(CASH) }],
    buying_power: [{ currency: 'USD', amount: String(CASH), basis: 'cash' }], data_freshness: freshness(),
  }));
  router.get('/accounts/:account/positions/all', (_req, res) => res.json({
    results: [{ instrument: { kind: 'stock', symbol: 'AAPL', raw_symbol: 'AAPL', description: nameOf('AAPL') }, units: String(HELD), price: String(PRICE), cost_basis: String(COST), currency: 'USD' }],
    data_freshness: freshness(),
  }));
  router.get('/accounts/:account/orders/recent', (_req, res) => res.json({
    results: book.newestFirst().map(({ id, symbol, side, quantity, type, limitPrice, isOpen, at }) => ({
      brokerage_order_id: id, status: statusOf({ symbol, isOpen }), order_type: { kind: type, limit_price: limitPrice }, total_quantity: String(quantity),
      filled_quantity: '0', canceled_quantity: isOpen ? '0' : String(quantity), execution_price: null, time_placed: at, time_updated: null, time_executed: null,
      legs: [{ instrument: { kind: 'stock', symbol }, action: side.toUpperCase() }],
    })),
    data_freshness: freshness(),
  }));
  router.post(['/symbols', '/accounts/:account/symbols'], ({ body: { substring: symbol } }, res) => res.json(isDotted(symbol) ? [
    { id: `stock-${symbol}`, symbol, raw_symbol: symbol, description: nameOf(symbol), currency: { id: DOLLAR, code: 'USD' }, exchange: { name: EXCHANGE }, type: { code: 'cs' } },
  ] : []));
  router.get('/accounts/:account/quotes', (req, res) => res.json([{ symbol: { id: req.query.symbols }, last_trade_price: PRICE }]));
  router.post('/trade/impact', (req, res) => {
    const { account_id: account, action, universal_symbol_id: stock, order_type, price, units } = req.body;
    const amount = units * (price ?? PRICE);
    res.json({
      trade: { account, action, order_type, price, units, symbol: { universal_symbol_id: stock, currency: { id: DOLLAR, code: 'USD' } } },
      trade_impacts: [{ currency: DOLLAR, remaining_cash: action === 'BUY' ? CASH - amount : CASH + amount, estimated_commission: 0, forex_fees: null }],
    });
  });
  router.post('/trade/place', async (req, res) => {
    book.arrived(req.body);
    const { action, universal_symbol_id: stock, order_type, units, price = null } = req.body;
    const symbol = stock.replace('stock-', '');
    if (symbol === 'NOPE') return res.status(400).json({ detail: NO });
    const taken = await book.take({ symbol, side: action.toLowerCase(), quantity: units, type: order_type.toLowerCase(), limitPrice: price }, res);
    return res.json({
      brokerage_order_id: taken.id, status: statusOf(taken), universal_symbol: { id: stock, symbol }, action, order_type, total_quantity: String(units), limit_price: price,
    });
  });
  router.post('/accounts/:account/trading/cancel', ({ body: { brokerage_order_id: id } }, res) => {
    if (!book.cancel(id)) return res.status(400).json({ detail: 'This order is not open.' });
    return res.json({ brokerage_order_id: id, raw_response: null });
  });
  return router;
}

const TOKEN = 'practice-access';
const REFRESH = 'practice-refresh';

/**
 * Signing in at a broker, without a page: the reader comes back at once. The code and the refresh token hold what the next
 * step needs, so a sign-in outlives a restart of this server.
 */
function signIn({ register, authorize, token, seconds, iss }) {
  const router = express.Router();
  router.post(register, (_req, res) => res.status(201).json({ client_id: 'practice-site' }));
  router.get(authorize, ({ query: { redirect_uri: back, state, code_challenge: challenge, scope } }, res) => {
    res.redirect(`${back}?${new URLSearchParams({ code: `${challenge} ${scope}`, state, ...(iss && { iss }) })}`);
  });
  router.post(token, ({ body: { code, code_verifier: verifier, refresh_token: refresh } }, res) => {
    const [proof, ...scopes] = (code ?? refresh).split(' ');
    const isRight = proof === (code ? createHash('sha256').update(verifier).digest('base64url') : REFRESH);
    if (!isRight) return res.status(400).json({ error: 'invalid_grant' });
    const scope = scopes.join(' ');
    return res.json({ access_token: TOKEN, refresh_token: `${REFRESH} ${scope}`, token_type: 'Bearer', expires_in: seconds, scope });
  });
  return router;
}

const requireToken = (refusal) => (req, res, next) => (req.get('Authorization') === `Bearer ${TOKEN}` ? next() : res.status(401).json(refusal));

function moomoo(book) {
  const questions = new Map(); // the order behind each question. It stays after the yes, so that a second yes counts as a second order
  const stocks = (row) => ({ body: { code_list: codes } }, res, name) => res.json({ ret_code: 0, ret_msg: 'success', data: { [name]: codes.map(row) } });
  const no = (res, errmsg) => res.json({ s: 'error', errcode: 1, errmsg, need_order_confirm: false });
  const toOrder = ({ id, symbol, side, quantity, type, limitPrice, isOpen, at }) => ({
    order_id: id, code: symbol, exchange: 'US', side: side.toUpperCase(), order_type: type.toUpperCase(), order_status: isOpen ? 'SUBMITTED' : 'CANCELLED_ALL',
    qty: String(quantity), price: String(limitPrice ?? 0), dealt_qty: '0', dealt_avg_price: '0', create_time: at.getTime() * 1000,
  });
  const take = async ({ code, side, qty, order_type: type, price }, res) => {
    const order = { symbol: code, side: side.toLowerCase(), quantity: Number(qty), type: type.toLowerCase(), limitPrice: price ? Number(price) : null };
    const { id } = await book.take(order, res);
    return res.json({ s: 'ok', d: { order_id: id } });
  };

  const router = express.Router();
  router.use(requireToken({ code: -12006, trace_id: 'practice' }));
  router.get('/accounts/authorized_trd_accs', (_req, res) => res.json({ s: 'ok', d: { accounts: [
    { account_id_str: '1001', security_firm: 'FUTUINC', enable_market: [2], univs_account_card_number: '0000000000001234', display_name: 'Cash Account (1234)' },
  ] } }));
  router.get('/accounts/:account/funds', (_req, res) => res.json({ s: 'ok', d: { total_assets: String(CASH + VALUE), us_cash: String(CASH), us_net_cash_power: String(CASH) } }));
  router.get('/accounts/:account/positions', (_req, res) => res.json({ s: 'ok', d: [{
    code: 'US.AAPL', security_type: 'STOCK', position_side: 'LONG', stock_name: nameOf('AAPL'), qty: String(HELD), currency: 'USD', nominal_price: String(PRICE),
    cost_price: String(COST), cost_price_valid: true, market_val: String(VALUE), pl_val: String(GAIN), pl_val_valid: true,
    pl_ratio: String((GAIN / (HELD * COST)) * 100), pl_ratio_valid: true,
  }] }));
  router.get('/accounts/:account/acctradinginfo', ({ query: { code, price } }, res) => res.json({
    s: 'ok', d: { max_cash_buy: String(Math.floor(CASH / (price ?? PRICE))), max_position_sell: String(code === 'US.AAPL' ? book.free() : 0) },
  }));
  router.get('/accounts/:account/orders', (_req, res) => res.json({ s: 'ok', d: { orders: book.newestFirst().map(toOrder), page_flag: '', completed: true } }));
  router.post('/accounts/:account/orders/detail', ({ body: { order_ids: ids } }, res) => res.json({
    s: 'ok', d: book.newestFirst().filter(({ id }) => ids.includes(id)).map(toOrder),
  }));
  router.post('/accounts/:account/orders', ({ body }, res) => {
    book.arrived(body);
    if (body.code === 'US.NOPE') return no(res, NO);
    if (body.code !== 'US.ASKS') return take(body, res);
    const id = randomUUID();
    questions.set(id, body);
    return res.json({ s: 'error', errcode: 108330261, errmsg: QUESTION, need_order_confirm: true, confirm_id: id });
  });
  router.post('/accounts/:account/order_confirm', ({ body }, res) => {
    book.arrived(body);
    const order = questions.get(body.confirm_id);
    return order ? take(order, res) : no(res, 'This question is not open any more.');
  });
  router.delete('/accounts/:account/orders/:id', (req, res) => (book.cancel(req.params.id) ? res.json({ s: 'ok' }) : no(res, 'This order is not open.')));

  router.get('/quote/search-quote', ({ query: { keyword } }, res) => res.json({
    ret_code: 0, ret_msg: 'success', data: { items: isDotted(keyword) ? [{ code: `US.${keyword}`, market: 'US', sec_type: 'STOCK' }] : [] },
  }));
  const describe = stocks((code) => ({ code, name: nameOf(code.slice(3)), exchange: EXCHANGE, stock_type: 'STOCK', state: 'NORMAL', suspension: false }));
  router.post('/quote/stock-basicinfo', (req, res) => describe(req, res, 'basic_list'));
  const price = stocks((code) => ({ code, last_price: PRICE, open_price: PRICE, data_time: Date.now() }));
  router.post('/quote/stock-quote', (req, res) => price(req, res, 'quote_list'));
  return router;
}

/** The server of Interactive Brokers speaks MCP: JSON-RPC messages, all at one address. An order there is a draft. */
function interactiveBrokers(book) {
  const contracts = ['AAPL']; // the number of a stock is its place in this list
  const contractOf = (symbol) => (contracts.includes(symbol) ? contracts.indexOf(symbol) : contracts.push(symbol) - 1) + 1;
  const tools = {
    get_flow_type: () => ({ flow_type: 'REVIEW_AND_APPROVE' }),
    get_account_positions: () => ({ positions: [{
      contract_id: contractOf('AAPL'), contract_description: 'AAPL', position: HELD, market_price: PRICE, market_value: VALUE, currency: 'USD', average_price: COST,
      unrealized_pnl: GAIN, asset_class: 'STK',
    }] }),
    get_account_balances: () => ({ balances: ['USD', 'BASE'].map((currency) => (
      { currency, cash_balance: CASH, net_liquidation_value: CASH + VALUE, stock_market_value: VALUE })) }),
    get_account_summary: () => ({ currency: 'USD' }),
    search_contracts: ({ query: symbol }) => ({ results: /^[A-Z]{1,5}( [A-Z])?$/.test(symbol) ? [{
      symbol, underlying_contract_id: contractOf(symbol), exchange: EXCHANGE, country_code: 'US', description: nameOf(symbol), sections: [{ security_type: 'STK' }],
    }] : [] }),
    get_price_snapshot: () => ({ last: { price: PRICE, ts: Math.floor(Date.now() / 1000) }, 'top-status': { status: 'REALTIME' } }),
    get_order_instructions: () => ({ instructions: book.newestFirst().filter(({ isOpen }) => isOpen).map(({ id, symbol, side, quantity, type, limitPrice, at }) => ({
      id, contract_id_ex: String(contractOf(symbol)), side: side.toUpperCase(), quantity, order_type: type.toUpperCase(), limit_price: limitPrice, tif: 'DAY',
      creation_time: at, symbol,
    })) }),
    async create_order_instruction(draft, res) {
      book.arrived(draft);
      const { contract_id_ex: contract, side, quantity, order_type: type, limit_price: limitPrice = null } = draft;
      const symbol = contracts[contract - 1];
      if (symbol === 'NOPE') throw new Error(NO);
      const { id } = await book.take({ symbol, side: side.toLowerCase(), quantity, type: type.toLowerCase(), limitPrice }, res);
      return { id, url: 'http://localhost/' }; // no page of Interactive Brokers, so the site gives no link to it
    },
    delete_order_instruction({ id }) {
      if (!book.cancel(id)) throw new Error(`Instruction with id ${id} does not exist`);
      return {};
    },
  };
  const methods = {
    initialize: ({ protocolVersion }) => ({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'practice-brokers', version: '1.0.0' } }),
    'tools/list': () => ({ tools: TOOLS }),
    async 'tools/call'({ name, arguments: args }, res) {
      try {
        return { structuredContent: await tools[name](args, res), content: [] };
      } catch ({ message }) {
        return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: -32400, message }) }] };
      }
    },
  };
  const router = express.Router();
  router.use(requireToken({}));
  router.post('/', async ({ body: { id, method, params } }, res) => {
    if (id === undefined) return res.status(202).end(); // a notice, which gets no answer
    return res.json({ jsonrpc: '2.0', id, result: await methods[method](params, res) });
  });
  router.get('/', (_req, res) => res.status(405).end()); // it opens no stream
  return router;
}

/** Starts the practice brokers. `orders` has every order they took, `placings` every request to place one. Any free port will do when none is named. */
export async function fakeBrokers(port = 0) {
  const received = { orders: [], placings: [] };
  const app = express();
  app.use((req, _res, next) => {
    console.log(req.method, req.path);
    next();
  });
  app.use(express.json(), express.urlencoded({ extended: false }));
  app.use('/paper-api.alpaca.markets/v2', alpaca(bookOf(received, 'Alpaca, practice money'), KEYS.alpacaPaper));
  app.use('/api.alpaca.markets/v2', alpaca(bookOf(received, 'Alpaca, real money'), KEYS.alpacaLive));
  app.use('/data.alpaca.markets', alpacaPrices);
  app.use('/api.snaptrade.com', snaptrade(bookOf(received, 'SnapTrade'), KEYS.snaptrade));
  app.use('/webapi.moomoo.com/oauth2', signIn({ register: '/register', authorize: '/authorize/confirm', token: '/token', seconds: 7200 }));
  app.use('/webapi.moomoo.com/api/v1.0', moomoo(bookOf(received, 'moomoo')));
  app.use('/api.ibkr.com/oauth2', signIn({ register: '/register', authorize: '/authorize', token: '/api/v1/token', seconds: 299, iss: 'https://api.ibkr.com' }));
  app.post('/api.ibkr.com/oauth2/api/v1/token/revoke', (_req, res) => res.json({}));
  app.use('/api.ibkr.com/v1/api/mcp-public', interactiveBrokers(bookOf(received, 'Interactive Brokers')));

  const server = app.listen(port, '127.0.0.1'); // so that no other computer reaches it
  await once(server, 'listening');
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  return { address: `http://127.0.0.1:${server.address().port}`, ...received, close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { address } = await fakeBrokers(PORT);
  const { alpacaPaper, alpacaLive, snaptrade: snaptradeKeys } = KEYS;
  console.log(`The practice brokers are ready. Nothing here is real.

In backend/.env:         BROKER_TEST_SERVER=${address}
Alpaca, practice money:  Key ID ${alpacaPaper.keyId}, Secret key ${alpacaPaper.secretKey}
Alpaca, "real" money:    Key ID ${alpacaLive.keyId}, Secret key ${alpacaLive.secretKey}
SnapTrade:               Client ID ${snaptradeKeys.clientId}, Consumer key ${snaptradeKeys.consumerKey}
moomoo and Interactive Brokers need no keys: signing in there works at once.

Every request of the site appears below. If none does, the site is not using this server.
`);
}
