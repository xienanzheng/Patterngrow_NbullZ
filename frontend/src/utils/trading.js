// The words and checks of the Trading tab.
import { formatNumber, formatPrice, NO_VALUE } from './format.js';

/** The order as it would be sent, or what is wrong with the form. */
export function readOrder({ symbol, side, qty }) {
  const ticker = symbol.trim().toUpperCase();
  const amount = Number(qty);
  if (!ticker) return { problem: 'Enter a ticker.' };
  if (!(Number.isFinite(amount) && amount > 0)) return { problem: 'Enter a quantity above zero.' };
  return { order: { symbol: ticker, side, qty: amount } };
}

const SIDES = { buy: 'Buy', sell: 'Sell' };
export const sideWords = (side) => SIDES[side] ?? NO_VALUE;

/** For example "Buy 10 AAPL". */
export const orderWords = ({ symbol, side, qty }) => `${sideWords(side)} ${formatNumber(qty, 9)} ${symbol}`;

/** How much was ordered: a number of shares, or an amount of money. The broker sends both as text. */
export function orderAmount({ qty, notional }) {
  if (qty != null) return formatNumber(Number(qty), 9);
  return notional != null ? formatPrice(Number(notional), 'USD') : NO_VALUE;
}

/** The broker's own status, for example "done_for_day", as words. */
export function statusWords(status) {
  if (!status) return 'Status not given';
  const words = status.replace('partially', 'partly').replaceAll('_', ' ');
  return words[0].toUpperCase() + words.slice(1);
}
