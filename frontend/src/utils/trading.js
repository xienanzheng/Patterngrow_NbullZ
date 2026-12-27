// The words and checks of the Trading page. What is not known is said, never guessed.
import { normalizeTicker } from './dashboardState.js';
import { formatNumber, formatPrice, NO_VALUE } from './format.js';

const US_STOCK = /^[A-Z]{1,5}(-[A-Z])?$/; // as on the server
const DECIMALS = 9; // some brokers count parts of a share this far

/** The order in the form as it will be sent, or what is wrong with the form. */
export function readOrder({ symbol: typed, side, quantity: shares, type, limitPrice: limit }) {
  if (!typed.trim()) return { problem: 'Enter a ticker.' };
  const symbol = normalizeTicker(typed);
  if (!US_STOCK.test(symbol)) return { problem: 'Enter a US stock or fund, such as AAPL or BRK-B.' };
  if (!side) return { problem: 'Choose Buy or Sell.' };
  const quantity = /^\s*\d{1,9}\s*$/.test(shares) ? Number(shares) : 0;
  if (!quantity) return { problem: 'Enter a whole number of shares, in digits only.' };
  if (type === 'market') return { order: { symbol, side, quantity, type, limitPrice: null } };
  const limitPrice = /^\s*(\d{1,9}(\.\d+)?|\.\d+)\s*$/.test(limit) ? Number(limit) : 0;
  if (!limitPrice || Number(limitPrice.toFixed(limitPrice < 1 ? 4 : 2)) !== limitPrice) {
    return { problem: 'Enter a limit price in digits, with a point and at most 2 decimals, or 4 below $1.' };
  }
  return { order: { symbol, side, quantity, type, limitPrice } };
}

const SIDES = { buy: 'Buy', sell: 'Sell' };
export const sideWords = (side) => SIDES[side] ?? NO_VALUE;

/** For example "Buy 10 AAPL". */
export const orderWords = ({ side, quantity, symbol }) => (
  `${SIDES[side] ?? 'Order for'} ${formatNumber(quantity, DECIMALS)} ${symbol ?? 'of something this site cannot name'}`);

/** For example "limit $190.00". A broker also lists orders made elsewhere, of other kinds and in currencies it does not name. */
export const termsWords = ({ type, limitPrice }, currency = null) => (
  [type?.replaceAll('_', ' ').toLowerCase(), limitPrice == null ? null : formatPrice(limitPrice, currency)].filter(Boolean).join(' '));

export const moneyWords = (isPaper) => (isPaper === true ? 'Practice money' : 'Real money');

const STATUSES = {
  open: 'Open',
  'partly filled': 'Partly filled',
  filled: 'Filled',
  cancelled: 'Cancelled',
  rejected: 'Rejected by the broker',
  expired: 'Expired',
  'waiting for you': 'Waiting for you at the broker',
};

/** How an order stands at the broker. One that has ended may have been filled in part. */
export function statusWords({ status, quantity, filledQuantity, averagePrice }) {
  const words = STATUSES[status] ?? "See your broker's app";
  const price = averagePrice == null ? '' : ` at ${formatPrice(averagePrice)}`;
  if (status === 'filled') return `${words}${price}`;
  if (!(filledQuantity > 0)) return words;
  const part = `${formatNumber(filledQuantity, DECIMALS)} of ${formatNumber(quantity, DECIMALS)}`;
  return status === 'partly filled' ? `${words}, ${part}${price}` : `${words}, after ${part} were filled${price}`;
}

const DRAFTS = 'Orders & Trades, AI Instructions';
const NOT_CONFIRMED = "The broker did not confirm this order. It may have been placed, so check the broker's own app."; // the server's general sentence
const NOT_KNOWN = "Your broker did not confirm this order. It may have been placed. Look in your broker's app before you order again.";

/** What happened to an order that the reader confirmed, by its status on this site. Only this page gives `declined`. */
const OUTCOMES = {
  sending: () => ['Sending', 'Please wait, and do not order again. This page says here how it ended.'],
  sent: ({ message }, broker) => ['Sent', message, `${broker} has the order. Look under Orders on this page to see when it is filled.`],
  waiting: ({ message }) => ['Waiting for you', message, "This order is not finished. Approve or decline it in your broker's app."],
  drafted: ({ message }) => {
    const where = message?.includes(DRAFTS) ? '' : ` Find the draft at Interactive Brokers under ${DRAFTS}.`;
    return ['Saved as a draft', message, `Nothing is ordered yet.${where} Check it and submit it there. It ends after 7 days.`];
  },
  question: ({ message }, broker) => [`${broker} has a question`, message, 'Nothing has been sent yet.'],
  refused: ({ message }) => ['Not placed', message],
  declined: () => ['Not sent from this page', "You chose not to send it here. Whether it was sent from another tab could not be checked, so look in your broker's app before you order again."],
  unknown: ({ message }) => ['Not known', NOT_KNOWN, message === NOT_CONFIRMED ? null : message],
};

/** The same as a title and lines of text. `broker` is the name of the brokerage. */
export function outcomeOf(order, broker) {
  const [what, ...lines] = (OUTCOMES[order.status] ?? OUTCOMES.unknown)(order, broker);
  return { title: `${what}: ${orderWords(order)}, ${termsWords(order, 'USD')}`, lines: lines.filter(Boolean) };
}

const ASK_EVERY_MS = 3000;
const GIVE_UP_MS = 2 * 60_000;
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Whether an order has an outcome since it was as `before`. While it is unchanged, the yes to it may still be on its way. */
const hasMoved = (before, order) => order.status !== 'sending' && (order.status !== before.status || order.questionId !== before.questionId);

/** Asks how an order ended, for at most two minutes. After that nobody knows, which is an outcome too. */
export async function followOrder(before, ask) {
  const giveUpAt = Date.now() + GIVE_UP_MS;
  while (Date.now() < giveUpAt) {
    await pause(ASK_EVERY_MS);
    const order = await ask().catch(() => null); // whatever went wrong with asking says nothing about the order
    if (order && hasMoved(before, order)) return order;
  }
  return { ...before, status: 'unknown', message: null };
}

/**
 * Sends the reader's yes to a preview, or to the question of a broker, with `send`. Once: when no clear answer comes back,
 * this only asks how the order stands.
 */
export async function sendOrder(before, send, ask) {
  try {
    const order = await send();
    if (hasMoved(before, order)) return order;
  } catch (error) {
    // The server says no before it asks a broker. Any other failure, such as a lost connection, says nothing.
    if (error.status >= 400 && error.status < 500) return { ...before, status: 'refused', message: error.message };
  }
  return followOrder(before, ask);
}

/**
 * The reader's no to the question of a broker. The server needs no word of it, because it ends a question by itself. But
 * another tab may have said yes, so this asks how the order stands: it can also be `sending`, or have another question.
 */
export async function declineOrder(before, ask) {
  const order = await ask().catch(() => null);
  if (!order) return { ...before, status: 'declined', message: null };
  if (order.status !== 'question' || order.questionId !== before.questionId) return order;
  return { ...before, status: 'refused', message: 'You chose not to send it, so nothing was ordered.' };
}

/**
 * The outcome that this page has, or the order as the server lists it when that says more: how a lost order ended, or what
 * another tab did. A question that was answered or declined here is no news, because the list may be from before.
 */
export function latestOf(outcome, orders) {
  const listed = orders?.find(({ id }) => id === outcome?.id);
  if (!listed || !['unknown', 'refused', 'declined'].includes(outcome.status) || listed.status === 'sending') return outcome;
  return listed.status === 'question' && listed.questionId === outcome.questionId ? outcome : listed;
}

/** What to say when the orders confirmed on this site could not be loaded, or null. Before connections are set up there are none. */
export const missingOrders = (setup, error) => (setup?.ready && error
  ? "The orders confirmed on this site could not be loaded, so one that is on its way may be missing here. Look in your broker's app before you order again."
  : null);

/** The time left to confirm, for example "4:59", or null when it is over. */
export function timeLeft(expiresAt, now) {
  const seconds = Math.floor((Date.parse(expiresAt) - now) / 1000);
  return seconds > 0 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : null;
}

export function accountLabel({ institution, name, lastDigits }) {
  const isNamed = institution && !name?.includes(institution);
  return [isNamed && institution, name, lastDigits && `ending in ${lastDigits}`].filter(Boolean).join(', ') || 'Account without a name';
}

/**
 * The account to order in. `found` is the answer with all accounts, and `choice` names the one the reader chose. An only
 * account needs no choice, but not while others could not be loaded: a practice account must never turn into a real one.
 */
export function chooseAccount(found, choice) {
  if (!found) return null;
  if (choice) return found.accounts.find(({ broker, id }) => broker === choice.broker && id === choice.id) ?? null;
  return found.accounts.length === 1 && !found.problems.length ? found.accounts[0] : null;
}

/** Why an account takes no orders from this site, or null. */
export function whyBlocked({ canTrade, reason, isPaper }, liveOrders) {
  if (!canTrade) return reason;
  return isPaper || liveOrders ? null : 'Real orders are switched off on this site.';
}

/**
 * What the sign-in page of a broker led to. The address of this page says so, and anybody can write an address: so a
 * success is only told when the connection is there, and nothing from the address is repeated.
 */
export function signInText({ broker: id, result }, { brokers, connections }) {
  const { name, beforeSignIn, signInProblems } = brokers.find((one) => one.id === id) ?? { name: 'your broker' };
  if (result === 'ok' && connections.some(({ broker, needsSignIn }) => broker === id && !needsSignIn)) return `${name} is connected.`;
  if (result === 'cancelled') return `You stopped signing in at ${name}, so nothing has changed here.`;
  if (signInProblems && Object.hasOwn(signInProblems, result)) return signInProblems[result];
  return [`Signing in at ${name} did not work, so nothing has changed here.`, beforeSignIn].filter(Boolean).join(' ');
}
