// What the watchlist shows: the saved tickers joined with their prices and, after a comparison, their scores.
import { formatMoment, formatSigned } from './format.js';

const LIMIT = 60; // tickers the server prices and scores in one go

/** "−10.3% to +11.5%". A stock can have a score and no range, which needs more days. */
export function rangeInPercent({ forecastRange: range }) {
  return range ? `${formatSigned(range.lowerPercent, 1)}%\u00a0to ${formatSigned(range.upperPercent, 1)}%` : 'Not enough history';
}

/**
 * One row for each saved ticker. `quotes` is the answer of /watchlist/quotes, null until it arrives and
 * `{ failed: true }` when it did not; `pricing` is whether it is asked for again. `scan` is the answer of /watchlist/scan,
 * or null before the first one.
 * `status` is 'loading', 'ok', 'not_found' or 'unavailable'.
 */
export function mergeWatchlist({ saved, quotes = null, pricing = false, scan = null }) {
  const find = (rows, symbol) => rows?.find((row) => row.symbol === symbol);
  return saved.map(({ id, symbol }) => {
    const quote = find(quotes?.rows, symbol);
    const scored = find(scan?.rows, symbol);
    const notFound = quote?.status === 'not_found' || Boolean(scan?.notFound?.includes(symbol));
    const withheld = scored?.conviction.insufficientData;
    return {
      id,
      symbol,
      status: notFound ? 'not_found' : quote?.status ?? (quotes && !pricing ? 'unavailable' : 'loading'),
      price: quote?.price ?? null,
      changePercent: quote?.changePercent ?? null,
      currency: quote?.currency ?? null,
      score: scored && !withheld ? scored.conviction.score : null,
      scoreText: !scan || notFound ? '' : withheld ? 'Not enough history' : scored?.conviction.label ?? 'Not checked',
      range: scored ? rangeInPercent(scored) : '',
    };
  });
}

const VALUES = { change: (row) => row.changePercent, score: (row) => row.score };

export const DEFAULT_SORT = { key: 'name', descending: false };

/** Pressing a column heading: names start at A, numbers at the highest, and a second press turns the order around. */
export function nextSort(sort, key) {
  return { key, descending: sort.key === key ? !sort.descending : key !== 'name' };
}

/** Rows without a value for the chosen column come last, whichever way it is sorted. */
export function sortWatchlist(rows, { key, descending }) {
  const way = descending ? -1 : 1;
  const byName = (a, b) => (a.symbol < b.symbol ? -1 : 1);
  const value = VALUES[key];
  if (!value) return [...rows].sort((a, b) => way * byName(a, b));
  return [...rows].sort((a, b) => {
    if (value(a) == null || value(b) == null) return (value(a) == null) - (value(b) == null) || byName(a, b);
    return way * (value(a) - value(b)) || byName(a, b);
  });
}

const leftOut = (omitted, done) => (omitted > 0 ? ` Only the ${LIMIT} added last were ${done}; ${omitted} ${omitted === 1 ? 'was' : 'were'} left out.` : '');

/** When the scores were calculated and which tickers have none. */
export function scanNote({ scannedAt, skipped = 0, omitted = 0 }) {
  return `Scores calculated ${formatMoment(scannedAt)} from one year of daily prices. The 80% range is for the price in 60 trading days.${
    skipped > 0 ? ` ${skipped} ${skipped === 1 ? 'ticker' : 'tickers'} could not be checked.` : ''}${leftOut(omitted, 'checked')}`;
}

/** When the prices were fetched, or that there are none. */
export function quotesNote(quotes) {
  if (!quotes) return '';
  if (quotes.failed) return 'Prices could not be loaded.';
  return `Prices checked ${formatMoment(quotes.fetchedAt)}.${leftOut(quotes.omitted ?? 0, 'priced')}`;
}
