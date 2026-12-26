// How every page writes numbers and dates. A missing value is '--', never 0.

export const NO_VALUE = '--';
const MINUS = '−';

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const digits = (value, minimum, maximum = minimum) => value.toLocaleString('en-US', {
  minimumFractionDigits: minimum, maximumFractionDigits: maximum,
});
// Rounded first: a fall too small to show has no sign.
const signOf = (value, decimals, plus) => (Number(value.toFixed(decimals)) === 0 ? '' : value < 0 ? MINUS : plus);

/** Cents from 1 up, four significant digits below, so no price is shown as 0. */
export function priceDecimals(value) {
  const size = Math.abs(value);
  return size > 0 && size < 1 ? Math.min(3 - Math.floor(Math.log10(size)), 12) : 2;
}

// A code, not a symbol, for all but the US dollar: 'GBp' is pence and has no symbol of its own.
const unit = (currency) => (currency === 'USD' ? '$' : currency ? `${currency} ` : '');

/** A price in full, whatever its size. Only a number when the currency is not known. */
export function formatPrice(value, currency = null) {
  if (!isNumber(value)) return NO_VALUE;
  return `${value < 0 ? MINUS : ''}${unit(currency)}${digits(Math.abs(value), priceDecimals(value))}`;
}

/** Money made or lost, with its sign. */
export function formatGain(value, currency = null) {
  if (!isNumber(value)) return NO_VALUE;
  return `${signOf(value, 2, '+')}${unit(currency)}${digits(Math.abs(value), 2)}`;
}

/** Market cap, revenue and the like: shortened from a million up. Not for prices. */
export function formatLargeMoney(value, currency = null) {
  if (!isNumber(value)) return NO_VALUE;
  const size = Math.abs(value);
  const step = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M']].find(([limit]) => size >= limit * 0.999995);
  if (!step) return formatPrice(value, currency);
  return `${value < 0 ? MINUS : ''}${unit(currency)}${digits(size / step[0], 2)}${step[1]}`;
}

/** Share counts and volumes, for example 12.3M. */
export function formatCompact(value) {
  if (!isNumber(value)) return NO_VALUE;
  return value.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1, signDisplay: 'negative' }).replace('-', MINUS);
}

/** A plain number with at most `decimals` decimals, or exactly that many when `fixed`. */
export function formatNumber(value, decimals = 2, { fixed = false } = {}) {
  if (!isNumber(value)) return NO_VALUE;
  return `${signOf(value, decimals, '')}${digits(Math.abs(value), fixed ? decimals : 0, decimals)}`;
}

/** A score or a difference, always with its sign. */
export function formatSigned(value, decimals = 2) {
  if (!isNumber(value)) return NO_VALUE;
  return `${signOf(value, decimals, '+')}${digits(Math.abs(value), decimals)}`;
}

/** A change in percent, where 5 means 5%. */
export const formatChange = (percent) => (isNumber(percent) ? `${formatSigned(percent)}%` : NO_VALUE);

/** A share of one as a whole percentage, where 0.5 means 50%. */
export const formatShare = (share) => (isNumber(share) ? `${digits(share * 100, 0)}%` : NO_VALUE);

/** A calendar date. Its own day is kept, whatever the reader's time zone. */
export function formatDay(value) {
  const time = typeof value === 'string' ? Date.parse(value.slice(0, 10)) : NaN;
  if (!Number.isFinite(time)) return NO_VALUE;
  return new Date(time).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
}

/** A moment, on the reader's own clock. */
export function formatMoment(value) {
  const time = Date.parse(value ?? '');
  if (!Number.isFinite(time)) return NO_VALUE;
  return new Date(time).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
