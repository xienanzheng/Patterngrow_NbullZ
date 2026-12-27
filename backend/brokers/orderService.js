import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { usMarketOpen } from '../utils/tradingDays.js';
import { liveOrdersOn, orderLimits } from './access.js';
import { BrokerError, logCause } from './errors.js';
import { openBroker, requireRealAccounts } from './index.js';
import { checkInstrument, checkLimitPrice, checkLimits, checkShares, orderValue, priceMoved, readOrder } from './orderRules.js';
import { seal, unseal } from './secretBox.js';

// The only way an order leaves this site: stored as a preview, claimed once by confirmOrder, sent once.

const MINUTE = 60_000;
const PREVIEW_LIFE = 5 * MINUTE;
const CLAIM_LIFE = MINUTE; // an order that has not gone out by then does not go out
const SENDING_LIFE = 2 * MINUTE; // so nobody works on it any more: a claim and the request that places the order take less
const DAY = 24 * 60 * MINUTE;

const REVIEW_AGAIN = 'Please review the order again.';
const UNKNOWN = { status: 'unknown', message: new BrokerError('UNKNOWN_OUTCOME').message };
// What a broker says when it has certainly not placed an order.
const REFUSALS = ['REFUSED', 'NOT_TRADABLE', 'SIGN_IN_AGAIN', 'RATE_LIMITED'];

const orders = () => supabaseAdmin.from('broker_orders');
const isoTime = (ms) => new Date(ms).toISOString();
const refContext = (userId, orderId) => `${userId}:order:${orderId}`;

function check(error) {
  // The database has not had backend/sql/broker_accounts.sql yet.
  if (['PGRST205', '42P01'].includes(error?.code)) throw new BrokerError('NOT_SET_UP');
  if (error) throw error;
}

async function readRow(userId, id) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new BrokerError('NOT_FOUND');
  const { data, error } = await orders().select('*').eq('id', id).eq('user_id', userId).maybeSingle();
  check(error);
  if (!data) throw new BrokerError('NOT_FOUND');
  return data;
}

/** What the browser gets of a row. An order that was still being sent long ago lost its answer. */
function toOrder(row, warnings = []) {
  const isLost = row.status === 'sending' && !(Date.now() - Date.parse(row.confirmed_at) <= SENDING_LIFE);
  const { status, message } = isLost ? UNKNOWN : row;
  return {
    id: row.id,
    broker: row.broker,
    accountId: row.account_id,
    accountName: row.account_name,
    isPaper: row.is_paper,
    symbol: row.symbol,
    instrument: row.instrument,
    side: row.side,
    quantity: row.quantity,
    type: row.order_type,
    limitPrice: row.limit_price,
    price: row.price,
    value: row.value,
    fees: row.fees,
    warnings,
    status,
    message: message ?? null,
    brokerOrderId: row.broker_order_id ?? null,
    url: row.url ?? null,
    expiresAt: row.expires_at,
    confirmedAt: row.confirmed_at ?? null,
  };
}

/** What this user's real orders of the last 24 hours are worth, sales and orders of unknown outcome included. */
export async function spentLastDay(userId, exceptOrderId) {
  const { data, error } = await orders()
    .select('id, value')
    .eq('user_id', userId)
    .eq('is_paper', false)
    .in('status', ['sending', 'sent', 'waiting', 'drafted', 'unknown'])
    .gte('confirmed_at', isoTime(Date.now() - DAY))
    .order('value', { ascending: false }); // the largest first, because the database gives at most 1,000 rows
  check(error);
  return data.filter((row) => row.id !== exceptOrderId).reduce((sum, row) => sum + Number(row.value), 0);
}

function requireRealOrders(userId, { type }) {
  requireRealAccounts(userId);
  if (!liveOrdersOn()) throw new BrokerError('REFUSED', 'Real orders are switched off on this site.');
  if (type === 'market' && !usMarketOpen(new Date())) {
    throw new BrokerError('REFUSED', 'The US market is closed, so a market order would wait and fill at a price nobody knows yet. Use a limit order.');
  }
}

async function requireWithinLimits(userId, orderId, value) {
  const problem = checkLimits({ value, spent: await spentLastDay(userId, orderId), limits: orderLimits() });
  if (problem) throw new BrokerError('REFUSED', problem);
}

async function tradingAccount(broker, accountId) {
  const account = (await broker.ask('listAccounts')).find((one) => one.id === accountId);
  if (!account) throw new BrokerError('NOT_FOUND', 'This account could not be found. It may belong to an earlier connection.');
  if (!account.canTrade) throw new BrokerError('NOT_TRADABLE', account.reason);
  return account;
}

/** Asks the broker what this order would be, and stores that. Nothing is placed. */
export async function previewOrder(user, { broker: brokerId, accountId, ...typed }) {
  const broker = await openBroker(user.id, brokerId);
  const { order, problem } = readOrder(typed);
  if (problem) throw new BrokerError('BAD_REQUEST', problem);

  const account = await tradingAccount(broker, accountId);
  const isPaper = account.isPaper === true;
  const partsOfShares = checkShares(order, isPaper);
  if (partsOfShares) throw new BrokerError('BAD_REQUEST', partsOfShares);
  if (!isPaper) requireRealOrders(user.id, order);

  const { instrument, price, fees, warnings, expiresAt, ref } = await broker.ask('preview', accountId, order);
  const wrongInstrument = checkInstrument(order, instrument);
  if (wrongInstrument) throw new BrokerError('NOT_TRADABLE', wrongInstrument);
  if (!(price > 0)) throw new BrokerError('NOT_TRADABLE', `The broker gave no price for ${order.symbol}, so this order cannot be checked.`);
  const badLimit = checkLimitPrice(order, price);
  if (badLimit) throw new BrokerError('REFUSED', [badLimit, ...warnings].join(' ')); // the warnings say when the price is old

  const id = randomUUID();
  const value = orderValue(order, price);
  if (!isPaper) await requireWithinLimits(user.id, id, value);

  const ends = Date.now() + PREVIEW_LIFE;
  const row = {
    id,
    user_id: user.id,
    broker: brokerId,
    account_id: accountId,
    account_name: account.name,
    is_paper: isPaper,
    symbol: order.symbol,
    instrument,
    side: order.side,
    quantity: order.quantity,
    order_type: order.type,
    limit_price: order.limitPrice,
    price,
    value,
    fees,
    // An empty one needs no key, so a practice account works before there is one.
    sealed_ref: Object.keys(ref).length ? seal(ref, refContext(user.id, id)) : null,
    status: 'previewed',
    expires_at: isoTime(expiresAt ? Math.min(ends, Date.parse(expiresAt)) : ends),
  };
  const { error } = await orders().insert(row);
  check(error);
  return toOrder(row, warnings);
}

/** Everything that has to be true at the moment of sending. Gives the function that sends. A market order gets its value anew. */
async function prepare(userId, row) {
  const broker = await openBroker(userId, row.broker);
  const account = await tradingAccount(broker, row.account_id);
  // The reader may have connected another account since, and practice money must never become real.
  if ((account.isPaper === true) !== row.is_paper) {
    throw new BrokerError('REFUSED', 'The connected account is no longer the one in the preview, so nothing was sent.');
  }

  const { symbol, side, quantity, order_type: type, limit_price: limitPrice, instrument, price, fees } = row;
  const order = { symbol, side, quantity, type, limitPrice };
  const preview = { instrument, price, fees, ref: row.sealed_ref ? unseal(row.sealed_ref, refContext(userId, row.id)) : {} };
  if (!row.is_paper) requireRealOrders(userId, order);

  if (type === 'market') {
    const now = await broker.ask('latestPrice', row.account_id, preview);
    if (priceMoved(price, now)) {
      throw new BrokerError('REFUSED', now > 0
        ? `The price has moved by more than 1% since the preview, so nothing was sent. ${REVIEW_AGAIN}`
        : `The broker gave no price for ${symbol} just now, so nothing was sent. ${REVIEW_AGAIN}`);
    }
    // Stored before the limits are checked, so that an order confirmed at the same time counts it too.
    row.value = orderValue(order, now);
    const { error } = await orders()
      .update({ value: row.value, updated_at: isoTime(Date.now()) })
      .eq('id', row.id)
      .eq('user_id', userId);
    check(error);
  }
  if (!row.is_paper) {
    await requireWithinLimits(userId, row.id, row.value);
    requireRealOrders(userId, order); // again, because the market may have closed since
  }
  // Nothing may wait between this check and sending.
  if (!(Date.now() - Date.parse(row.confirmed_at) <= CLAIM_LIFE)) {
    throw new BrokerError('REFUSED', `This took too long, so nothing was sent. ${REVIEW_AGAIN}`);
  }
  return () => broker.ask('place', row.account_id, order, preview, row.id);
}

/** Sends a claimed order at most once. Never throws, because whatever happened is the answer. */
async function send(userId, row) {
  let place;
  try {
    place = await prepare(userId, row);
  } catch (error) {
    logCause(error);
    if (error instanceof BrokerError) {
      const isAway = ['UNREACHABLE', 'RATE_LIMITED'].includes(error.code);
      return { status: 'refused', message: isAway ? `The broker could not be reached, so nothing was sent. ${REVIEW_AGAIN}` : error.message };
    }
    console.error(`Order ${row.id} could not be checked:`, error?.message ?? error);
    return { status: 'refused', message: `Something went wrong on the server, so nothing was sent. ${REVIEW_AGAIN}` };
  }
  try {
    const { status, brokerOrderId, url, message = null } = await place();
    return { status, broker_order_id: brokerOrderId, url, message };
  } catch (error) {
    logCause(error);
    if (error instanceof BrokerError && REFUSALS.includes(error.code)) return { status: 'refused', message: error.message };
    // Without the message, which may repeat what was sent.
    console.error(`It is not known whether order ${row.id} was placed:`, error?.code ?? error?.name);
    return UNKNOWN;
  }
}

/** Sends a preview. A second confirm of the same order finds it claimed, and only tells how it stands. */
export async function confirmOrder(user, orderId) {
  const row = await readRow(user.id, orderId);
  if (row.status !== 'previewed') return toOrder(row);
  if (!(Date.parse(row.expires_at) > Date.now())) throw new BrokerError('PREVIEW_EXPIRED');

  const now = isoTime(Date.now());
  const { data, error } = await orders()
    .update({ status: 'sending', confirmed_at: now, updated_at: now })
    .eq('id', orderId)
    .eq('user_id', user.id)
    .eq('status', 'previewed')
    .gt('expires_at', now)
    .select();
  check(error);
  const [claimed] = data;
  if (!claimed) {
    const current = await readRow(user.id, orderId);
    if (current.status === 'previewed') throw new BrokerError('PREVIEW_EXPIRED');
    return toOrder(current);
  }

  const outcome = await send(user.id, claimed);
  const { error: saveError } = await orders()
    .update({ ...outcome, updated_at: isoTime(Date.now()) })
    .eq('id', orderId)
    .eq('user_id', user.id);
  if (saveError) console.error(`Order ${orderId} is ${outcome.status}, which could not be saved:`, saveError.message);
  return toOrder({ ...claimed, ...outcome });
}

export async function getOrder(user, id) {
  return toOrder(await readRow(user.id, id));
}

/** The last 50, without the previews that were never confirmed. */
export async function listSiteOrders(user) {
  const { data, error } = await orders()
    .select('*')
    .eq('user_id', user.id)
    .neq('status', 'previewed')
    .order('created_at', { ascending: false })
    .limit(50);
  check(error);
  return data.map((row) => toOrder(row));
}
