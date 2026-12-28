import express from 'express';
import { liveOrdersOn, mayUseRealAccounts, orderLimits } from '../brokers/access.js';
import { deleteConnection, listConnections, saveConnection } from '../brokers/connections.js';
import { BrokerError, logCause, sendBrokerError } from '../brokers/errors.js';
import { adapterFor, adapters, openBroker, requireRealAccounts } from '../brokers/index.js';
import { finishSignIn, revokeAccess, startSignIn } from '../brokers/oauth.js';
import { answerOrder, confirmOrder, declineOrder, getOrder, listSiteOrders, previewOrder, spentLastDay } from '../brokers/orderService.js';
import { isSecretBoxReady } from '../brokers/secretBox.js';
import { requireAuth } from '../utils/authMiddleware.js';
import { brokerReadLimiter, cancelLimiter, orderLimiter, publicLimiter } from '../utils/rateLimits.js';

const router = express.Router();

/** This site's own address as the reader's browser knows it, as in index.js. */
function siteOf(req) {
  const forwarded = (header) => req.get(header)?.split(',')[0].trim();
  return `${forwarded('x-forwarded-proto') ?? req.protocol}://${forwarded('x-forwarded-host') ?? req.get('host')}`;
}

const SIGN_IN_COOKIE = 'pg_broker_signin';

// The broker sends the reader's browser here, without the bearer token of this site. The state and the cookie take its place.
router.get('/callback', publicLimiter, async (req, res) => {
  const cookie = new RegExp(`(?:^|; )${SIGN_IN_COOKIE}=([\\w-]+)`).exec(req.get('cookie'))?.[1];
  const { broker, result } = await finishSignIn({ query: req.query, cookie, origin: siteOf(req) });
  res.redirect(`/dashboard?${new URLSearchParams({ tab: 'trading', ...(broker && { broker }), signin: result })}`);
});

router.use(requireAuth);

const route = (handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (error) {
    sendBrokerError(res, error);
  }
};

// Everybody may connect a practice account here. The other brokers are for users who may use real accounts.
const PRACTICE_BROKER = 'alpaca';

let isLogged = false;
/** Tells the owner of the site, once per start of the server, why no broker can be connected. The page only says that it is not set up. */
function logMissing(hasTables) {
  if (isLogged) return;
  isLogged = true;
  const missing = [];
  if (!hasTables) missing.push('the tables of backend/sql/broker_accounts.sql');
  if (!isSecretBoxReady()) missing.push('a BROKER_ENCRYPTION_KEY that this server can read');
  console.warn('No broker can be connected yet. Missing:', missing.join(' and '));
}

router.get('/connections', route(async (req, res) => {
  const userId = req.user.id;
  const [connections, spent] = await Promise.all([
    listConnections(userId),
    spentLastDay(userId).catch((error) => {
      if (error.code === 'NOT_SET_UP') return null;
      throw error;
    }),
  ]);
  const realAccounts = mayUseRealAccounts(userId);
  const ready = isSecretBoxReady() && spent !== null;
  if (!ready && realAccounts) logMissing(spent !== null);
  res.json({
    ready,
    realAccounts,
    // Only for those who may use real accounts. Nobody else needs to know whether real money moves here, or how much.
    liveOrders: realAccounts && liveOrdersOn(),
    userId,
    limits: realAccounts ? { ...orderLimits(), spent } : null,
    connections,
    brokers: adapters
      .filter(({ id }) => realAccounts || id === PRACTICE_BROKER)
      .map(({ id, name, kind, fields, terms, beforeSignIn, signInProblems, afterDisconnect }) => (
        { id, name, kind, fields, terms, beforeSignIn, signInProblems, afterDisconnect, paperOnly: !realAccounts })),
  });
}));

/** The fields this broker asks for and nothing else. One word of plain characters, which is all an HTTP header takes. */
function readCredentials({ name: broker, fields }, typed) {
  const entries = fields.map(({ name }) => [name, typeof typed?.[name] === 'string' ? typed[name].trim() : '']);
  if (!entries.every(([, value]) => /^[!-~]{1,200}$/.test(value))) {
    throw new BrokerError('BAD_REQUEST', `${broker} needs each of these, without spaces: ${fields.map(({ label }) => label).join(', ')}.`);
  }
  return Object.fromEntries(entries);
}

router.put('/connections/:broker', brokerReadLimiter, route(async (req, res) => {
  const userId = req.user.id;
  const adapter = adapterFor(req.params.broker);
  if (adapter.id !== PRACTICE_BROKER) requireRealAccounts(userId);
  if (adapter.oauth) throw new BrokerError('BAD_REQUEST', `${adapter.name} is connected by signing in there, not with keys.`);
  if (adapter.terms && req.body?.agreed !== true) throw new BrokerError('BAD_REQUEST', `To connect ${adapter.name}, agree to its terms first.`);
  const credentials = readCredentials(adapter, req.body?.credentials);
  if (!isSecretBoxReady()) throw new BrokerError('NOT_SET_UP'); // before the credentials go anywhere
  const { isPaper, label } = await adapter.verify(credentials);
  if (!isPaper) requireRealAccounts(userId);
  const agreement = adapter.terms && { url: adapter.terms.url, at: new Date().toISOString() }; // the proof that the reader said yes
  await saveConnection(userId, adapter.id, { credentials: { ...credentials, ...(agreement && { agreement }) }, isPaper, label });
  res.json({ connection: (await listConnections(userId)).find((one) => one.broker === adapter.id) });
}));

router.post('/connections/:broker/start', brokerReadLimiter, route(async (req, res) => {
  const site = siteOf(req);
  const { url, cookie } = await startSignIn(req.user, adapterFor(req.params.broker), site);
  res.cookie(SIGN_IN_COOKIE, cookie, { httpOnly: true, sameSite: 'lax', secure: site.startsWith('https:'), path: '/api/broker', maxAge: 10 * 60_000 });
  res.json({ url });
}));

router.delete('/connections/:broker', route(async (req, res) => {
  const adapter = adapterFor(req.params.broker);
  await revokeAccess(req.user.id, adapter);
  await deleteConnection(req.user.id, adapter.id);
  res.status(204).send();
}));

// The address in the answer signs the reader in at the broker's service, so it is neither stored nor logged.
router.post('/connections/:broker/portal', brokerReadLimiter, route(async (req, res) => {
  const userId = req.user.id;
  const adapter = adapterFor(req.params.broker);
  requireRealAccounts(userId);
  if (!adapter.portalLink) throw new BrokerError('NOT_FOUND', `${adapter.name} has no page for adding a brokerage.`);
  const reconnect = req.body?.reconnect ?? null;
  if (reconnect !== null && (typeof reconnect !== 'string' || !reconnect)) throw new BrokerError('BAD_REQUEST');
  const opened = await openBroker(userId, adapter.id);
  // The page that asks is on this site, or index.js would have stopped it. Its address differs from this server's while developing.
  const site = req.get('origin') ?? siteOf(req);
  res.json({ url: await opened.ask('portalLink', { returnUrl: `${site}/dashboard?tab=trading`, reconnect }) });
}));

/**
 * What `task` gives, or null with the reason in `problems`, so one broker's trouble never hides the rest. `isPaper` is whether
 * it is about practice money, null when that is not known.
 */
async function attempt(problems, { broker, isPaper = null }, task) {
  try {
    return await task();
  } catch (error) {
    logCause(error);
    if (!(error instanceof BrokerError)) console.error(`Broker ${broker} failed:`, error?.message ?? error);
    const { code, message } = error instanceof BrokerError ? error : new BrokerError('UNREACHABLE');
    const isTold = problems.some((problem) => problem.broker === broker && problem.isPaper === isPaper && problem.message === message);
    if (!isTold) problems.push({ broker, isPaper, code, message });
    return null;
  }
}

/** Every account at every connected broker, each with the open connection it came from. */
async function loadAccounts(userId, problems) {
  const connections = await listConnections(userId);
  const found = await Promise.all(connections.map(({ broker, isPaper }) => attempt(problems, { broker, isPaper }, async () => {
    const opened = await openBroker(userId, broker);
    return (await opened.ask('listAccounts')).map((account) => ({ opened, account: { broker, ...account } }));
  })));
  return found.flatMap((accounts) => accounts ?? []);
}

router.get('/accounts', brokerReadLimiter, route(async (req, res) => {
  const problems = [];
  const found = await loadAccounts(req.user.id, problems);
  res.json({ accounts: found.map(({ account }) => account), problems });
}));

router.get('/accounts/:broker/:accountId', brokerReadLimiter, route(async (req, res) => {
  const { broker, accountId } = req.params;
  const opened = await openBroker(req.user.id, broker);
  const problems = [];
  const [positions, orders] = await Promise.all(['listPositions', 'listOrders']
    .map((method) => attempt(problems, { broker, isPaper: opened.isPaper }, () => opened.ask(method, accountId))));
  res.json({ positions: positions?.rows ?? null, omitted: positions?.omitted ?? null, orders, problems });
}));

router.get('/holdings', brokerReadLimiter, route(async (req, res) => {
  const problems = [];
  const found = await loadAccounts(req.user.id, problems);
  const lists = (await Promise.all(found.map(({ opened, account: { broker, id, isPaper } }) => attempt(problems, { broker, isPaper }, async () => {
    const { rows, omitted } = await opened.ask('listPositions', id);
    return { rows: rows.map((position) => ({ broker, accountId: id, ...position })), omitted };
  })))).filter(Boolean);
  res.json({
    accounts: found.map(({ account }) => account),
    positions: lists.flatMap(({ rows }) => rows),
    omitted: lists.reduce((sum, { omitted }) => sum + omitted, 0),
    problems,
    asOf: new Date().toISOString(),
  });
}));

router.post('/orders/preview', orderLimiter, route(async (req, res) => {
  res.status(201).json({ order: await previewOrder(req.user, req.body) });
}));

router.post('/orders/:id/confirm', orderLimiter, route(async (req, res) => {
  res.json({ order: await confirmOrder(req.user, req.params.id) });
}));

router.post('/orders/:id/answer', orderLimiter, route(async (req, res) => {
  res.json({ order: await answerOrder(req.user, req.params.id, req.body?.questionId) });
}));

router.post('/orders/:id/decline', orderLimiter, route(async (req, res) => {
  res.json({ order: await declineOrder(req.user, req.params.id, req.body?.questionId) });
}));

router.get('/orders/:id', route(async (req, res) => {
  res.json({ order: await getOrder(req.user, req.params.id) });
}));

router.get('/orders', route(async (req, res) => {
  res.json({ orders: await listSiteOrders(req.user) });
}));

router.post('/accounts/:broker/:accountId/orders/:orderId/cancel', cancelLimiter, route(async (req, res) => {
  const { broker, accountId, orderId } = req.params;
  await (await openBroker(req.user.id, broker)).ask('cancel', accountId, orderId);
  res.status(204).send();
}));

export default router;
