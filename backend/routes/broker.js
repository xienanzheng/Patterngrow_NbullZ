import express from 'express';
import { liveOrdersOn, mayUseRealAccounts, orderLimits } from '../brokers/access.js';
import { deleteConnection, listConnections, saveConnection } from '../brokers/connections.js';
import { BrokerError, logCause, sendBrokerError } from '../brokers/errors.js';
import { adapterFor, adapters, openBroker, requireRealAccounts } from '../brokers/index.js';
import { confirmOrder, getOrder, listSiteOrders, previewOrder, spentLastDay } from '../brokers/orderService.js';
import { isSecretBoxReady } from '../brokers/secretBox.js';
import { requireAuth } from '../utils/authMiddleware.js';
import { brokerReadLimiter, orderLimiter } from '../utils/rateLimits.js';

const router = express.Router();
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
  res.json({
    ready: isSecretBoxReady() && spent !== null,
    realAccounts,
    liveOrders: liveOrdersOn(),
    userId,
    limits: { ...orderLimits(), spent },
    connections,
    brokers: adapters
      .filter(({ id }) => realAccounts || id === PRACTICE_BROKER)
      .map(({ id, name, kind, fields }) => ({ id, name, kind, fields, paperOnly: !realAccounts })),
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
  const credentials = readCredentials(adapter, req.body?.credentials);
  if (!isSecretBoxReady()) throw new BrokerError('NOT_SET_UP'); // before the credentials go anywhere
  const { isPaper, label } = await adapter.verify(credentials);
  if (!isPaper) requireRealAccounts(userId);
  await saveConnection(userId, adapter.id, { credentials, isPaper, label });
  res.json({ connection: (await listConnections(userId)).find((one) => one.broker === adapter.id) });
}));

router.delete('/connections/:broker', route(async (req, res) => {
  await deleteConnection(req.user.id, adapterFor(req.params.broker).id);
  res.status(204).send();
}));

/** What `task` gives, or null with the reason in `problems`, so one broker's trouble never hides the rest. */
async function attempt(problems, broker, task) {
  try {
    return await task();
  } catch (error) {
    logCause(error);
    if (!(error instanceof BrokerError)) console.error(`Broker ${broker} failed:`, error?.message ?? error);
    const { code, message } = error instanceof BrokerError ? error : new BrokerError('UNREACHABLE');
    const isTold = problems.some((problem) => problem.broker === broker && problem.message === message);
    if (!isTold) problems.push({ broker, code, message });
    return null;
  }
}

/** Every account at every connected broker, each with the open connection it came from. */
async function loadAccounts(userId, problems) {
  const connections = await listConnections(userId);
  const found = await Promise.all(connections.map(({ broker }) => attempt(problems, broker, async () => {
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
    .map((method) => attempt(problems, broker, () => opened.ask(method, accountId))));
  res.json({ positions, orders, problems });
}));

router.get('/holdings', brokerReadLimiter, route(async (req, res) => {
  const problems = [];
  const found = await loadAccounts(req.user.id, problems);
  const positions = await Promise.all(found.map(({ opened, account: { broker, id } }) => attempt(problems, broker, async () => (
    (await opened.ask('listPositions', id)).map((position) => ({ broker, accountId: id, ...position }))
  ))));
  res.json({
    accounts: found.map(({ account }) => account),
    positions: positions.flatMap((list) => list ?? []),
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

router.get('/orders/:id', route(async (req, res) => {
  res.json({ order: await getOrder(req.user, req.params.id) });
}));

router.get('/orders', route(async (req, res) => {
  res.json({ orders: await listSiteOrders(req.user) });
}));

router.post('/accounts/:broker/:accountId/orders/:orderId/cancel', brokerReadLimiter, route(async (req, res) => {
  const { broker, accountId, orderId } = req.params;
  await (await openBroker(req.user.id, broker)).ask('cancel', accountId, orderId);
  res.status(204).send();
}));

export default router;
