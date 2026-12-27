// What My page shows first, and the rows of the reader's stocks.
import { formatChange, formatDay, formatMoment, formatNumber } from './format.js';
import { fitsPrices } from './secondOpinion.js';

export const HORIZON_WORDS = { 5: '1 week', 20: '1 month', 60: '3 months' };
/** For example "3 month call". */
export const callName = (horizonDays) => `${HORIZON_WORDS[horizonDays].replace('months', 'month')} call`;

const DAY_MS = 86_400_000;
const MOST_LINES = 5;
const NEAR_DAYS = 3;
// A move stands out from this size in percent, and from this many usual days of the stock itself.
const BIG_MOVE = 2;
const USUAL_DAYS = 2.5;

/** The weekdays after one date up to another. The browser does not know the exchanges' holidays, so they count too. */
function weekdaysBetween(from, to) {
  let count = 0;
  for (let time = Date.parse(from) + DAY_MS; time <= Date.parse(to); time += DAY_MS) {
    if (![0, 6].includes(new Date(time).getUTCDay())) count += 1;
  }
  return count;
}

// For a stock that has stopped trading, the last change stays the same for months. It is no news then.
function hasMoved({ changePercent, usualMovePercent, asOf }, today) {
  if (changePercent == null || usualMovePercent == null || weekdaysBetween(asOf.slice(0, 10), today) > NEAR_DAYS) return false;
  return Math.abs(changePercent) >= Math.max(BIG_MOVE, USUAL_DAYS * usualMovePercent);
}

// `asOf` is in UTC, where the next day begins on an evening in the US. Coins trade then.
const moveText = ({ changePercent, usualMovePercent, asOf }, today) => `Moved ${formatChange(changePercent)} ${
  asOf.slice(0, 10) >= today ? 'today' : 'on its last trading day'}. A usual day is about ${formatNumber(usualMovePercent, 2, { fixed: true })}%.`;

/**
 * The stocks to look at first: one line each, five at most. `today` is the reader's date. The words of an alert are
 * left out because they can hold a score, which is never a reason here.
 */
export function attentionList({ stocks, alerts, predictions, today }) {
  const ending = predictions
    .filter(({ status, targetDate }) => status === 'open' && weekdaysBetween(today, targetDate) <= NEAR_DAYS)
    .sort((a, b) => a.targetDate.localeCompare(b.targetDate));
  const moved = stocks
    .filter((stock) => hasMoved(stock, today))
    .sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent));
  const lines = [
    ...alerts.map(({ symbol, triggeredAt }) => ({ symbol, reason: `An alert went off ${formatMoment(triggeredAt)}.` })),
    ...ending.map(({ symbol, horizonDays, targetDate }) => ({
      symbol, reason: `Your ${callName(horizonDays)} ends ${formatDay(targetDate)}.`,
    })),
    ...moved.map((stock) => ({ symbol: stock.symbol, reason: moveText(stock, today) })),
    ...stocks.filter(({ status }) => status === 'not_found').map(({ symbol }) => ({ symbol, reason: 'No prices any more.' })),
  ];
  return lines.filter(({ symbol }, i) => lines.findIndex((line) => line.symbol === symbol) === i).slice(0, MOST_LINES);
}

const percentFrom = (start, end) => (end / start - 1) * 100;

/**
 * One row for each stock of /api/home/stocks, with what /api/home has `saved` for it. The range is in percent from the
 * price, and the second opinion from its own last close. What is missing is null.
 */
export function myStockRows({ stocks, saved, horizonDays }) {
  return stocks.map(({ symbol, status, price, changePercent, currency, ranges }) => {
    const { secondOpinion, news } = saved?.[symbol] ?? {};
    const expected = secondOpinion?.points[horizonDays]?.value;
    return {
      symbol,
      status,
      price,
      changePercent,
      currency,
      range: ranges ? {
        lowerPercent: percentFrom(price, ranges[horizonDays].lower), upperPercent: percentFrom(price, ranges[horizonDays].upper),
      } : null,
      secondOpinion: expected != null && fitsPrices(secondOpinion, { lastClose: price }) ? percentFrom(secondOpinion.lastClose, expected) : null,
      news: news?.sentiment ?? null,
    };
  });
}

// The three requests of the page, as `{ data, error }`: `data` is null until it arrives, and stays when a later one fails.
const hasAlerts = ({ data }) => Boolean(data) && !data.missing.includes('alerts');

/**
 * Whether the reader has a stock, a call or an alert. An account counts as in use when that could not be read, and not
 * yet while it is loading.
 */
export function isInUse({ home, stocks, predictions }) {
  if (home.error || stocks.error || predictions.error || home.data?.missing.includes('alerts')) return true;
  // `saved` names the stocks long before their prices are there.
  return [home.data?.alerts, Object.keys(home.data?.saved ?? {}), stocks.data?.rows, predictions.data?.rows].some((list) => list?.length);
}

/** Says that a load failed. With figures on the page from before, it is only the refresh that did. */
export const failedText = (what, hasFigures) => `${what} could not be ${hasFigures ? 'refreshed, so what you see is from before' : 'loaded'}.`;

/** What attentionList did not have, so that an empty list is not taken for good news. Empty when it had everything. */
export function uncheckedText({ home, predictions, stocks }) {
  const failed = [
    { name: 'alerts', failed: home.error || (home.data && !hasAlerts(home)), old: hasAlerts(home) },
    { name: 'your calls', failed: predictions.error, old: predictions.data },
    { name: 'prices', failed: stocks.error, old: stocks.data },
    { name: 'some prices', failed: !stocks.error && stocks.data?.rows.some(({ status }) => status === 'unavailable') },
  ].filter((part) => part.failed);
  const names = (parts) => parts.map(({ name }) => name).join(', ');
  const [old, lost] = [failed.filter((part) => part.old), failed.filter((part) => !part.old)];
  return [
    lost.length ? `Could not be checked: ${names(lost)}.` : null,
    old.length ? `Could not be refreshed, so what you see is from before: ${names(old)}.` : null,
  ].filter(Boolean).join(' ');
}

/** The same for what /api/home has saved for the stocks: the second opinion where it is shown, and the news. */
export function savedProblem({ data, error }, showSecondOpinion) {
  if (!data && !error) return '';
  const parts = [...(showSecondOpinion ? [['secondOpinion', 'TimesFM']] : []), ['news', 'News']];
  const hasPart = ([part]) => Boolean(data) && !data.missing.some((name) => name === part || name === 'watchlist');
  const names = (list) => list.map(([, name]) => name).join(' and ');
  const [old, lost] = [parts.filter(hasPart), parts.filter((part) => !hasPart(part))];
  return [lost.length ? failedText(names(lost), false) : null, error && old.length ? failedText(names(old), true) : null].filter(Boolean).join(' ');
}
