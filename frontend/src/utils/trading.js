// The words and checks of the Trading tab.
import { formatNumber, formatPrice, NO_VALUE } from './format.js';

const DECIMALS = 9; // Alpaca counts parts of a share this far

/** The order as it would be sent, or what is wrong with the form. */
export function readOrder({ symbol, side, qty }) {
  const ticker = symbol.trim().toUpperCase();
  const amount = Number(Number(qty).toFixed(DECIMALS)); // rounded here, so that what is confirmed is what is sent
  if (!ticker) return { problem: 'Enter a ticker.' };
  if (!(Number.isFinite(amount) && amount > 0)) return { problem: `Enter a quantity above zero, with at most ${DECIMALS} decimals.` };
  return { order: { symbol: ticker, side, qty: amount } };
}

const SIDES = { buy: 'Buy', sell: 'Sell' };
export const sideWords = (side) => SIDES[side] ?? NO_VALUE;

/** For example "Buy 10 AAPL". */
export const orderWords = ({ symbol, side, qty }) => `${sideWords(side)} ${formatNumber(qty, DECIMALS)} ${symbol}`;

/**
 * What to say when an order did not go through as hoped. Only a 4xx answer is a refusal. After any other
 * failure, such as a lost connection or a 504, Alpaca may already have the order.
 */
export function orderProblem(order, { status, message }) {
  return status >= 400 && status < 500
    ? `Not placed: ${orderWords(order)}. ${message}`
    : `No clear answer came back, so it is not known whether "${orderWords(order)}" was placed. Check the recent orders before you send it again.`;
}

/** How much was ordered: a number of shares, or an amount of money. The broker sends both as text. */
export function orderAmount({ qty, notional }) {
  if (qty != null) return formatNumber(Number(qty), DECIMALS);
  return notional != null ? formatPrice(Number(notional), 'USD') : NO_VALUE;
}

/** The broker's own status, for example "done_for_day", as words. */
export function statusWords(status) {
  if (!status) return 'Status not given';
  const words = status.replace('partially', 'partly').replaceAll('_', ' ');
  return words[0].toUpperCase() + words.slice(1);
}
