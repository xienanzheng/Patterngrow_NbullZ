// The words and checks of the Trading page. What is not known is said, never guessed.
import { loadProblem, normalizeTicker } from './dashboardState.js';
import { formatMoment, formatNumber, formatPrice, NO_VALUE } from './format.js';

const US_STOCK = /^[A-Z]{1,5}(-[A-Z])?$/; // as on the server
const DECIMALS = 9; // some brokers count parts of a share this far

export const EMPTY_FORM = { symbol: null, side: '', quantity: '', type: 'limit', limitPrice: '' }; // no symbol follows the stock on the chart

/** The form after an order ended: what was in it comes back after a clear no, but never over what the reader has typed since. */
export const formAfter = (status, kept, now) => (status === 'refused' && now === EMPTY_FORM ? kept : now);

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
export function statusWords({ status, quantity, filledQuantity, averagePrice }, currency = null) {
  const words = STATUSES[status] ?? "See your broker's app";
  const price = averagePrice == null ? '' : ` at ${formatPrice(averagePrice, currency)}`;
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
  question: ({ message, confirmedAt, isPaper }, broker) => [
    `${broker} has a question`, message, `Asked ${formatMoment(confirmedAt)}. ${moneyWords(isPaper)}.`, 'Nothing has been sent yet.',
  ],
  refused: ({ message }) => ['Not placed', message],
  declined: () => ['Not sent from this page', "You chose not to send it here. Whether it was sent from another tab could not be checked, so look in your broker's app before you order again."],
  unknown: ({ message }) => ['Not known', NOT_KNOWN, message === NOT_CONFIRMED ? null : message],
};

/** The same as a title and lines of text. `broker` is the name of the brokerage. */
export function outcomeOf(order, broker) {
  const [what, ...lines] = (OUTCOMES[order.status] ?? OUTCOMES.unknown)(order, broker);
  return { title: `${what}: ${orderWords(order)}, ${termsWords(order, 'USD')}`, lines: lines.filter(Boolean) };
}

const LATER = {
  waiting: () => "This only goes through if you approve it in your broker's app. What became of it is shown there.",
  drafted: (broker) => `This is only ordered if you submit it at ${broker} within 7 days of saving it. What became of it is shown there.`,
  question: () => 'Nothing has been sent yet.',
};

/** What the list of earlier orders says under one that was not finished. This site never learns what became of it at the broker. */
export const listedLine = ({ status }, broker) => LATER[status]?.(broker) ?? null;

const ASK_EVERY_MS = 3000;
const GIVE_UP_MS = 2 * 60_000;
const PREVIEW_MS = 5 * 60_000 + 3 * ASK_EVERY_MS; // the longest that a preview can wait for its yes, and the two looks after that
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Whether an order has an outcome since it was as `before`. While it is unchanged, the yes to it may still be on its way. */
const hasMoved = (before, order) => order.status !== 'sending' && (order.status !== before.status || order.questionId !== before.questionId);

/**
 * Asks how an order ended, for at most two minutes. After that nobody knows, which is an outcome too. A yes that has not
 * reached the server still can until the preview is over, so then this asks until that is certain.
 */
export async function followOrder(before, ask) {
  const startedAt = Date.now();
  let giveUpAt = startedAt + GIVE_UP_MS;
  let isOver = false; // whether the server has said that the preview has no second left
  while (Date.now() < giveUpAt) {
    await pause(ASK_EVERY_MS);
    const order = await ask().catch(() => null); // whatever went wrong with asking says nothing about the order
    if (order && hasMoved(before, order)) return order;
    if (order?.status === 'previewed' && order.secondsLeft != null) {
      // The server rounds down, so the first time a part of a second can be left for a yes. The next look is seconds later.
      if (isOver) return { ...before, status: 'refused', message: 'This order did not reach the site in time, so nothing was sent.' };
      isOver = order.secondsLeft === 0;
      giveUpAt = startedAt + PREVIEW_MS;
    }
  }
  return { ...before, status: 'unknown', message: null };
}

// The server says no before it asks a broker. Any other failure, such as a lost connection, says nothing.
const isClearNo = ({ status }) => status >= 400 && status < 500;

/**
 * Sends the reader's yes to a preview, or to the question of a broker, with `send`. Once: when no clear answer comes back,
 * this only asks how the order stands.
 */
export async function sendOrder(before, send, ask) {
  try {
    const order = await send();
    if (hasMoved(before, order)) return order;
  } catch (error) {
    if (isClearNo(error)) return { ...before, status: 'refused', message: error.message };
  }
  return followOrder(before, ask);
}

/**
 * The reader's no to the question of a broker, told to the server with `decline`, which gives the order as it then stands.
 * Another tab may have said yes, so it can also be `sending`, or have another question. When the server did not hear the no,
 * `ask` gives how the order stands. It then ends the question by itself.
 */
export async function declineOrder(before, decline, ask) {
  const order = await decline().catch(ask).catch(() => null);
  if (!order) return { ...before, status: 'declined', message: null };
  if (order.status !== 'question' || order.questionId !== before.questionId) return order;
  return { ...before, status: 'refused', message: 'You chose not to send it, so nothing was ordered.' };
}

/**
 * The order to show at the top after the page was loaded again: one that is still on its way, or the newest one while the
 * broker has a question about it. An older question stays in the list, because the reader may have sent that order again since.
 */
export const unfinishedOrder = (orders) => orders?.find(({ status }, place) => status === 'sending' || (status === 'question' && place === 0));

/**
 * Whether an order was confirmed again after the outcome that this page has. One that is not known, and without the time of
 * its yes, may be that same yes.
 */
const isSentAgain = (outcome, listed) => (outcome.status !== 'unknown' || Boolean(outcome.confirmedAt))
  && Date.parse(listed.confirmedAt) > (Date.parse(outcome.confirmedAt) || 0);

/**
 * The outcome that this page has, or the order as the server lists it when that says more: how a lost order ended, or what
 * another tab did. A question that was answered or declined here is no news, because the list may be from before.
 */
export function latestOf(outcome, orders) {
  const listed = orders?.find(({ id }) => id === outcome?.id);
  if (!listed || !['unknown', 'refused', 'declined'].includes(outcome.status)) return outcome;
  if (!['sending', 'question'].includes(listed.status)) return listed;
  const isNews = listed.status === 'question' && outcome.status === 'unknown' ? listed.questionId !== outcome.questionId : isSentAgain(outcome, listed);
  return isNews ? listed : outcome;
}

/** The listed orders without the `last` one. The server does not know which questions were `declined` here, so this page says it. */
export const earlierOrders = (orders = [], last, declined) => orders
  .filter(({ id }) => id !== last?.id)
  .map((order) => latestOf(declined.find(({ id }) => id === order.id), orders) ?? order);

/** What to say when the broker took the request to cancel an order. Interactive Brokers lists only the drafts that still wait. */
export const cancelledText = (order, broker) => (broker === 'ibkr'
  ? `Interactive Brokers was asked to delete the draft "${orderWords(order)}". It is deleted when it is gone from the list.`
  : `The broker was asked to cancel ${orderWords(order)}. It is cancelled when the list says so.`);

/** What to say when cancelling an order at the broker did not work. */
export const cancelProblem = (order, error) => (isClearNo(error)
  ? `"${orderWords(order)}" was not cancelled. ${loadProblem(error)}`
  : `It is not known whether "${orderWords(order)}" was cancelled. Look at the list below or in your broker's app.`);

/** What to say when the orders confirmed on this site could not be loaded, or null. Before connections are set up there are none. */
export const missingOrders = (setup, error) => (setup?.ready && error
  ? "The orders confirmed on this site could not be loaded, so one that is on its way may be missing here. Look in your broker's app before you order again."
  : null);

/**
 * The time left to confirm, for example "4:59", or null when it is over. The clock of the reader may be wrong, so this only
 * takes from it how long ago the answer arrived. Without `secondsLeft` there is only the time of the server to go by.
 */
export function timeLeft({ secondsLeft, expiresAt, arrivedAt }, now) {
  const end = secondsLeft == null ? Date.parse(expiresAt) : arrivedAt + secondsLeft * 1000;
  const seconds = Math.floor((end - now) / 1000);
  return seconds > 0 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : null;
}

export function accountLabel({ institution, name, lastDigits }) {
  const isNamed = institution && !name?.includes(institution);
  const hasDigits = lastDigits && name?.replace(/\W+$/, '').endsWith(lastDigits); // as in "Cash Account (1234)"
  return [isNamed && institution, name, lastDigits && !hasDigits && `ending in ${lastDigits}`].filter(Boolean).join(', ') || 'Account without a name';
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

/** Why an account takes no orders from this site, or null. `liveOrders` is undefined until the settings have loaded. */
export function whyBlocked({ canTrade, reason, isPaper }, liveOrders) {
  if (!canTrade) return reason;
  if (isPaper || liveOrders) return null;
  return liveOrders === false ? 'Real orders are switched off on this site.'
    : 'The settings of this site have not loaded, so it is not known whether real orders are switched on.';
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
