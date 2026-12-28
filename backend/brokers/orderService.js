import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { usMarketOpen } from '../utils/tradingDays.js';
import { liveOrdersOn, orderLimits } from './access.js';
import { BrokerError, checkStored as check, logCause } from './errors.js';
import { openBroker, requireRealAccounts } from './index.js';
import { checkInstrument, checkLimitPrice, checkLimits, checkShares, orderValue, priceMoved, priceWarnings, readOrder } from './orderRules.js';
import { seal, unseal } from './secretBox.js';

// The only way an order leaves this site: stored as a preview, claimed once by confirmOrder, sent once.
// The same goes for the yes to a question that the broker asks first, with answerOrder.

const MINUTE = 60_000;
const PREVIEW_LIFE = 5 * MINUTE;
const CLAIM_LIFE = MINUTE; // an order that has not gone out by then does not go out
const SENDING_LIFE = 2 * MINUTE; // so nobody works on it any more: a claim and the request that places the order take less
const QUESTION_LIFE = 10 * MINUTE;
const DAY = 24 * 60 * MINUTE;
const PREVIEW_KEPT = 10 * MINUTE; // after its end, for a page that still asks about it
const DAY_CAP = 300; // rows of one user, so that nobody can fill the database

const REVIEW_AGAIN = 'Please review the order again.';
const ANOTHER = 'Another order at this account went out less than three minutes ago, so nothing was sent. Please wait a moment and review the order again.';
const UNKNOWN = { status: 'unknown', message: new BrokerError('UNKNOWN_OUTCOME').message };
const NOT_ANSWERED = { status: 'refused', message: "The broker's question was not answered, so nothing was sent." };
const DECLINED = { status: 'refused', message: 'You chose not to send it, so nothing was ordered.' };
const CLOSED = 'The US market is closed. This order waits at your broker and can trade on the next trading day.';
// What a broker says when it has certainly not placed an order.
const REFUSALS = ['REFUSED', 'NOT_TRADABLE', 'SIGN_IN_AGAIN', 'RATE_LIMITED'];

const orders = () => supabaseAdmin.from('broker_orders');
const isoTime = (ms) => new Date(ms).toISOString();
const refContext = (userId, orderId) => `${userId}:order:${orderId}`;

async function readRow(userId, id) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new BrokerError('NOT_FOUND');
  const { data, error } = await orders().select('*').eq('id', id).eq('user_id', userId).maybeSingle();
  check(error);
  if (!data) throw new BrokerError('NOT_FOUND');
  return data;
}

const isOlder = (time, life) => !(Date.now() - Date.parse(time) <= life);

/** How an order stands. One that was still being sent long ago lost its answer, and a question does not wait for ever. */
function standing(row) {
  if (row.status === 'sending' && isOlder(row.confirmed_at, SENDING_LIFE)) return UNKNOWN;
  if (row.status === 'question' && isOlder(row.updated_at, QUESTION_LIFE)) return NOT_ANSWERED;
  return row;
}

/** What the browser gets of a row. */
function toOrder(row, warnings = []) {
  const { status, message } = standing(row);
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
    questionId: status === 'question' ? row.question_id : null,
    brokerOrderId: row.broker_order_id ?? null,
    url: row.url ?? null,
    expiresAt: row.expires_at,
    // For the page to count from, because the clock of the reader's computer may be wrong.
    secondsLeft: status === 'previewed' ? Math.max(0, Math.floor((Date.parse(row.expires_at) - Date.now()) / 1000)) : null,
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

/** Whether an order is still on its way, or its outcome was stored within the last minute. */
const isRecent = ({ status, confirmed_at: confirmed, updated_at: updated }) => (
  status === 'sending' ? !isOlder(confirmed, SENDING_LIFE) : !isOlder(updated, MINUTE));

/**
 * An order that is on its way, or went out a moment ago, may not have used up the cash or the shares at the broker yet.
 * Two that are confirmed at the same moment may both end here. To let the earlier one go could let both go.
 */
async function requireNoOther(userId, { id, broker, account_id: accountId }) {
  const { data, error } = await orders()
    .select('status, confirmed_at, updated_at')
    .eq('user_id', userId)
    .eq('broker', broker)
    .eq('account_id', accountId)
    .eq('is_paper', false)
    .neq('id', id)
    .in('status', ['sending', 'sent', 'waiting', 'unknown'])
    .gte('confirmed_at', isoTime(Date.now() - SENDING_LIFE - MINUTE));
  check(error);
  if (data.some(isRecent)) throw new BrokerError('REFUSED', ANOTHER);
}

/** Removes the previews that nobody can use any more, and stops a user with too many rows of one day. */
async function requireRoom(userId) {
  const { error } = await orders()
    .delete()
    .eq('user_id', userId)
    .eq('status', 'previewed')
    .lt('expires_at', isoTime(Date.now() - PREVIEW_KEPT));
  if (error) console.warn('Old previews could not be removed:', error.message);

  // The count is null before the SQL has been run, which storing the preview then says.
  const { count, error: countError } = await orders()
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .gte('created_at', isoTime(Date.now() - DAY));
  check(countError);
  if (count >= DAY_CAP) {
    throw new BrokerError('RATE_LIMITED', `This site takes at most ${DAY_CAP} orders and previews from you in 24 hours. Please try again later.`);
  }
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
  await requireRoom(user.id);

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
  if (badLimit) throw new BrokerError('REFUSED', [badLimit, ...priceWarnings(warnings)].join(' '));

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
  // A draft at Interactive Brokers waits for the reader, and not for the market.
  const waits = brokerId !== 'ibkr' && !usMarketOpen(new Date());
  return toOrder(row, waits ? [...warnings, CLOSED] : warnings);
}

/**
 * Everything that has to be true at the moment of sending. Gives the function that sends: `method` is 'place', or 'answer'
 * for the yes to a question. An order whose price is read anew gets its value anew.
 */
async function prepare(userId, row, method) {
  if (!row.is_paper) await requireNoOther(userId, row);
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

  let now = null;
  if (type === 'market') {
    now = await broker.ask('latestPrice', row.account_id, preview);
    if (priceMoved(price, now)) {
      throw new BrokerError('REFUSED', now > 0
        ? `The price has moved by more than 1% since the preview, so nothing was sent. ${REVIEW_AGAIN}`
        : `The broker gave no price for ${symbol} just now, so nothing was sent. ${REVIEW_AGAIN}`);
    }
    preview.price = now; // what checkFunds counts with
  }
  if (!row.is_paper) {
    // Another order may have used the cash or the shares since. For a sale this may also tell what a share is worth now.
    const priceOfShares = await broker.ask('checkFunds', row.account_id, order, preview);
    now ??= priceOfShares;
  }
  if (now) {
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
  if (isOlder(row.confirmed_at, CLAIM_LIFE)) {
    throw new BrokerError('REFUSED', `This took too long, so nothing was sent. ${REVIEW_AGAIN}`);
  }
  if (method === 'answer') return () => broker.ask('answer', row.account_id, preview.ref, row.id);
  return () => broker.ask('place', row.account_id, order, preview, row.id, Date.parse(row.confirmed_at) + CLAIM_LIFE);
}

/** Sends a claimed order, or the yes to its question, at most once. Never throws, because whatever happened is the answer. */
async function send(userId, row, method) {
  let sendNow;
  try {
    sendNow = await prepare(userId, row, method);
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
    const { status, brokerOrderId, url, message = null, question, ref } = await sendNow();
    if (status === 'question') {
      return { status, message: question, question_id: randomUUID(), sealed_ref: seal(ref, refContext(userId, row.id)) };
    }
    return { status, broker_order_id: brokerOrderId, url, message };
  } catch (error) {
    logCause(error);
    if (error instanceof BrokerError && REFUSALS.includes(error.code)) return { status: 'refused', message: error.message };
    // Without the message, which may repeat what was sent.
    console.error(`It is not known whether order ${row.id} was placed:`, error?.code ?? error?.name);
    return UNKNOWN;
  }
}

/** The order, taken for this request alone, or undefined when it is not in the state that `isReady` asks for any more. */
async function claim(userId, orderId, isReady) {
  const now = isoTime(Date.now());
  const claiming = orders()
    .update({ status: 'sending', message: null, confirmed_at: now, updated_at: now })
    .eq('id', orderId)
    .eq('user_id', userId);
  const { data, error } = await isReady(claiming).select();
  check(error);
  return data[0];
}

async function sendClaimed(userId, claimed, method) {
  const outcome = await send(userId, claimed, method);
  const { error } = await orders()
    .update({ ...outcome, updated_at: isoTime(Date.now()) })
    .eq('id', claimed.id)
    .eq('user_id', userId);
  if (error) console.error(`Order ${claimed.id} is ${outcome.status}, which could not be saved:`, error.message);
  return toOrder({ ...claimed, ...outcome });
}

/** Sends a preview. A second confirm of the same order finds it claimed, and only tells how it stands. */
export async function confirmOrder(user, orderId) {
  const row = await readRow(user.id, orderId);
  if (row.status !== 'previewed') return toOrder(row);
  if (!(Date.parse(row.expires_at) > Date.now())) throw new BrokerError('PREVIEW_EXPIRED');

  const claimed = await claim(user.id, orderId, (rows) => rows.eq('status', 'previewed').gt('expires_at', isoTime(Date.now())));
  if (!claimed) {
    const current = await readRow(user.id, orderId);
    if (current.status === 'previewed') throw new BrokerError('PREVIEW_EXPIRED');
    return toOrder(current);
  }
  return sendClaimed(user.id, claimed, 'place');
}

/**
 * Sends the reader's yes to the question of the broker. A yes may lead to another question, so it names the one the reader
 * has seen. When that is not the open one, this only tells how the order stands.
 */
export async function answerOrder(user, orderId, questionId) {
  const row = await readRow(user.id, orderId);
  if (standing(row).status !== 'question' || row.question_id !== questionId) return toOrder(row);
  const claimed = await claim(user.id, orderId, (rows) => rows
    .eq('status', 'question').eq('question_id', questionId).gte('updated_at', isoTime(Date.now() - QUESTION_LIFE)));
  return claimed ? sendClaimed(user.id, claimed, 'answer') : getOrder(user, orderId);
}

/** Stores the reader's no to the question of the broker, who placed nothing and is not told. As with a yes, only to the open one. */
export async function declineOrder(user, orderId, questionId) {
  const row = await readRow(user.id, orderId);
  if (typeof questionId !== 'string' || !questionId) throw new BrokerError('BAD_REQUEST');
  if (row.status !== 'question' || row.question_id !== questionId) return toOrder(row);
  const { error } = await orders()
    .update({ ...DECLINED, updated_at: isoTime(Date.now()) })
    .eq('id', orderId)
    .eq('user_id', user.id)
    .eq('status', 'question')
    .eq('question_id', questionId);
  check(error);
  return getOrder(user, orderId);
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
