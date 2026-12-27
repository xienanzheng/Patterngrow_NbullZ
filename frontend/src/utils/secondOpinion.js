// The forecast the daily job makes with TimesFM. It is shown beside the main forecast and used nowhere else.
import { forecastForInterval } from './dashboardState.js';
import { formatDay, formatPrice } from './format.js';

export const SECOND_OPINION_MODEL = 'timesfm-2.5'; // its name in the forecast record
export const SECOND_OPINION_NAME = 'Second opinion (TimesFM)';
export const SECOND_OPINION_TEST = 'TimesFM, an AI model from Google. In testing it missed by slightly more than the main forecast (12.8% against 12.1% at 60 days).';

// Also kept in this browser, for when the account cannot be read or cannot hold it yet.
const SHOWN_KEY = 'pg:second-opinion:v1';

/** Null when nothing was chosen in this browser. */
export function loadSecondOpinionShown() {
  try {
    const saved = localStorage.getItem(SHOWN_KEY);
    return ['on', 'off'].includes(saved) ? saved === 'on' : null;
  } catch {
    return null;
  }
}

export function saveSecondOpinionShown(shown) {
  try {
    localStorage.setItem(SHOWN_KEY, shown ? 'on' : 'off');
  } catch {
    // Storage is full or blocked: the choice still holds until the page is closed.
  }
}

// Yahoo restates earlier prices when a stock splits; a saved forecast stays in the old shares. So the close of
// the forecast's own day tells: it is the same price, a few cents of correction aside, unless the stock has split.
const SAME_PRICE = 1.02;
// Without that close there is only the newest price. Ordinary moves count too then, so this finds 2 for 1 and
// larger splits, but not every 3 for 2 and no 5 for 4.
const NEAR_PRICE = 1.4;

/** Whether a saved forecast was made at a price that fits today's prices. It does when there is none to compare with. */
export function fitsPrices({ asOf, lastClose: madeAt }, { recentCloses, lastClose } = {}) {
  const sameDay = recentCloses?.find((day) => day.date === asOf)?.close;
  const price = sameDay ?? lastClose;
  return !(price > 0) || Math.max(price / madeAt, madeAt / price) <= (sameDay ? SAME_PRICE : NEAR_PRICE);
}

/**
 * `{ opinion }` to draw, or `{ missing }` with the reason. `saved` is the answer of /second-opinion, null when the
 * request failed, and `basis` the `modelBasis` of /insights, when it has loaded.
 */
export function secondOpinionView(symbol, saved, basis) {
  if (!saved) return { missing: 'The second opinion could not be loaded. Press Refresh to try again.' };
  const { status, asOf, lastClose, points } = saved;
  if (status === 'stale') return { missing: `The last second opinion is from ${formatDay(asOf)}, too old to show.` };
  // 'missing' also covers a table the server could not read, so this does not say that none was saved.
  if (status !== 'ok' || !asOf || !(lastClose > 0) || !points?.length) {
    return { missing: `There is no second opinion for ${symbol} right now. TimesFM runs on weekday evenings, for stocks on your watchlist.` };
  }
  if (!fitsPrices(saved, basis)) {
    return { missing: `The second opinion of ${formatDay(asOf)} is not shown. It was made at a price of ${formatPrice(lastClose)}, which does not fit the prices here. That happens when a stock splits.` };
  }
  return { opinion: { asOf, lastClose, points } };
}

/**
 * The opinion with one point for each bar of the chart. On weekly and monthly charts it takes the dates of `forecast`,
 * the main forecast at that spacing: other dates would give the shared time axis extra steps. Only its own last day,
 * the one the card gives, is always there.
 */
export function opinionForInterval(opinion, forecast, interval) {
  if (!opinion) return null;
  const dates = new Set(forecast.map((point) => point.date));
  const points = interval === '1d' || !dates.size
    ? forecastForInterval(opinion.points, interval)
    : opinion.points.filter((point) => dates.has(point.date) || point === opinion.points.at(-1));
  return { ...opinion, points };
}
