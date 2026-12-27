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

const moveText = ({ changePercent, usualMovePercent, asOf }, today) => `Moved ${formatChange(changePercent)} ${
  asOf.slice(0, 10) === today ? 'today' : 'on its last trading day'}. A usual day is about ${formatNumber(usualMovePercent, 2, { fixed: true })}%.`;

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

/** Whether nothing is saved yet. The three are the answers of the page's requests, null until they arrive. */
export function isNewAccount({ home, stocks, predictions }) {
  if (!home || !stocks || !predictions || home.missing.includes('alerts')) return false;
  return !stocks.rows.length && !predictions.rows.length && !home.alerts.length;
}
