import { money } from './numbers.js';
import { usStock } from './symbols.js';

// What an order has to be, before and after the broker is asked. Nothing here asks anybody.

const MAX = 1_000_000_000; // shares, and dollars a share
const LIMIT_MARGIN = 0.1;
const MARKET_ROOM = 0.02;
const PRICE_MARGIN = 0.01;
const PRICE_LIFE = 5 * 60_000;
const newYorkTime = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' });

/** The tiny allowance is for binary fractions: 0.1 + 0.2 is a hair more than 0.3. What is not a number is over every limit. */
export const isOver = (value, limit) => !(value <= limit * (1 + 1e-9));

// Each text can be read in one way only. With \d*\.?\d+ a long one that is no number takes seconds, and the whole server waits.
const NUMBER = /^(\d+(\.\d+)?|\.\d+)$/;

/** The number as it was typed, or null. Not 1e3, which is sooner a slip than a thousand. */
function readNumber(value, decimals) {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !NUMBER.test(text.trim())) return null;
  const number = Number(text);
  return number > 0 && number <= MAX && Number(number.toFixed(decimals)) === number ? number : null;
}

/** US prices have cents from $1 on, and hundredths of a cent below it. */
function readPrice(value) {
  const price = readNumber(value, 4);
  return price < 1 ? price : readNumber(value, 2);
}

/** The order in `body`, or what the reader has to change. */
export function readOrder(body) {
  const { symbol: typed, side, quantity: shares, type, limitPrice: limit } = body ?? {};
  const symbol = typeof typed === 'string' ? typed.trim().toUpperCase() : null;
  if (!usStock(symbol)) return { problem: 'Enter a US stock or fund, such as AAPL or BRK-B.' };
  if (side !== 'buy' && side !== 'sell') return { problem: 'Choose buy or sell.' };
  if (type !== 'limit' && type !== 'market') return { problem: 'Choose a limit order or a market order.' };

  const quantity = readNumber(shares, 9);
  if (!quantity) return { problem: 'Enter a number of shares above zero and up to 1,000,000,000, with at most 9 decimals.' };
  const limitPrice = type === 'limit' ? readPrice(limit) : null;
  if (type === 'limit' && !limitPrice) return { problem: 'Enter a limit price above zero, with at most 2 decimals, or 4 below $1.' };
  return { order: { symbol, side, quantity, type, limitPrice } };
}

/** Parts of a share are for practice money only. */
export function checkShares({ quantity }, isPaper) {
  return isPaper || Number.isInteger(quantity) ? null : 'Enter a whole number of shares. Only practice accounts take parts of a share.';
}

/** `instrument` is what the broker found. Its symbol is not repeated, because it may be anything. */
export function checkInstrument({ symbol }, instrument) {
  if (instrument?.symbol !== symbol) return `The broker answered with something other than ${symbol}, so this order cannot be sent.`;
  if (instrument.currency !== 'USD') {
    return `${symbol} is not priced in US dollars at this broker. Only US stocks and funds in US dollars can be ordered here.`;
  }
  return null;
}

/** Catches a slip of the keyboard: a limit far on the wrong side of the market is filled at once, at a bad price. */
export function checkLimitPrice({ side, type, limitPrice }, price) {
  if (type !== 'limit') return null;
  const isWorse = side === 'buy' ? isOver(limitPrice, price * (1 + LIMIT_MARGIN)) : isOver(price * (1 - LIMIT_MARGIN), limitPrice);
  if (!isWorse) return null;
  return `Your limit of ${money(limitPrice)} is more than 10% ${side === 'buy' ? 'above' : 'below'} the last price of ${money(price)}.`;
}

/** What an order counts for. A sale whose limit is below the price brings in the price, not the limit. */
export function orderValue({ side, quantity, type, limitPrice }, price) {
  if (type === 'market') return quantity * price;
  return quantity * (side === 'sell' ? Math.max(limitPrice, price) : limitPrice);
}

/**
 * Why a sale would need borrowed shares, or null. A broker lends shares and money to a margin account, so an adapter
 * asks this before a real sale, and checkCash before a real purchase. `held` and `cash` are null when the broker does not say.
 * `left` is what is held and not in another sale, or null when that is not known. `others` says which sales those are.
 */
export function checkHeld({ symbol, quantity }, held, left = held, others = 'still open') {
  if (left === null) return `The broker did not say how much ${symbol} this account holds, so this order cannot be sent.`;
  if (!isOver(quantity, left)) return null;
  const after = left === held ? '' : ` after the sales that are ${others}`;
  return `This order sells more ${symbol} than this account holds${after}. This site sells no borrowed shares.`;
}

/** The cash that a purchase needs beyond its value, because a market order may be filled above the last price. */
export const roomFor = (order, price) => (order.type === 'market' ? orderValue(order, price) * MARKET_ROOM : 0);

/** The end of a refusal for too little cash, which says what roomFor has added. */
export const noBorrowing = ({ type }) => `${type === 'market' ? 'A market order can cost more than the last price, so this site counts 2% more for it. ' : ''}This site sends no orders with borrowed money.`;

/** `waiting` is what other purchases may cost, `others` says which those are, and `fees` is what the broker takes for this one. */
export function checkCash(order, price, cash, { waiting = 0, others = 'still open', fees = 0 } = {}) {
  if (cash === null) return 'The broker did not say how much cash this account has, so this order cannot be sent.';
  if (!isOver(orderValue(order, price) + roomFor(order, price) + fees, cash - waiting)) return null;
  const costs = `${fees ? ' with its fee' : ''} ${order.type === 'market' ? 'may cost' : 'costs'}`;
  const after = waiting ? ` after the purchases that are ${others}` : '';
  return `This order${costs} more than this account has in cash, which is ${money(cash - waiting)}${after}. ${noBorrowing(order)}`;
}

/** Why no purchase goes out next to one that may cost anything. */
export const openPurchaseProblem = (broker) => `Another purchase is still open at ${broker}, and its cost is not known yet. Nothing was sent. Please review the order again when it has filled.`;

/** For real orders, in US dollars. `spent` is what the other orders of the last 24 hours come to. */
export function checkLimits({ value, spent, limits: { perOrder, perDay } }) {
  if (isOver(value, perOrder)) return `This order is worth ${money(value)}. One real order can be at most ${money(perOrder)} on this site.`;
  if (isOver(spent + value, perDay)) {
    return `With this order, your real orders of the last 24 hours would be worth ${money(spent + value)}. They can be at most ${money(perDay)} on this site.`;
  }
  return null;
}

/** When a price is from, in words, if that is more than five minutes ago. Else null. */
export const oldSince = (time) => (Date.now() - time > PRICE_LIFE ? newYorkTime.format(time) : null);

/** For a price that may be older than the broker says, or that has no time at all. */
export const DELAYED_PRICE = 'This price may be delayed.';

export const oldPriceWarning = (since) => `This price is from ${since} in New York. The stock may cost more or less now.`;

/** Those of an adapter's warnings that are one of these two. */
export const priceWarnings = (warnings) => warnings.filter((warning) => warning.startsWith('This price '));

/** Why no market order with real money goes out at a price from `since`: it may cost anything. */
export const oldPriceProblem = (symbol, since) => `The last price for ${symbol} is from ${since} in New York. That is too old for a market order. Use a limit order.`;

/** By more than 1%. A price that is not known counts as moved. */
export function priceMoved(before, now) {
  return !(now > 0) || isOver(Math.abs(now - before), before * PRICE_MARGIN);
}
