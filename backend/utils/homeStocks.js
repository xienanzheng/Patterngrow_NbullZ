import { splitDays } from './accountability.js';
import { loadModelHistory } from './computeSignals.js';
import { predictFuturePrices } from './predictions.js';
import { createRequestCache } from './requestCache.js';
import { LOADABLE_SYMBOL } from './symbolSearch.js';
import { finishedSessions } from './tradingDays.js';
import { HORIZONS } from './userPredictions.js';

const CACHE_TTL_MS = 5 * 60_000;
const USUAL_DAYS = 60;
const BLANK = { price: null, changePercent: null, currency: null, asOf: null, usualMovePercent: null, ranges: null, splits: null };

const cached = createRequestCache({ maxEntries: 500 });

/** The median size of the last 60 finished days' changes, in percent. `null` when there are fewer. */
function usualMove(history) {
  const closes = finishedSessions(history).slice(-USUAL_DAYS - 1).map((bar) => bar.close);
  if (closes.length <= USUAL_DAYS) return null;
  const sizes = closes.slice(1).map((close, i) => Math.abs(close / closes[i] - 1) * 100).sort((a, b) => a - b);
  return (sizes[USUAL_DAYS / 2 - 1] + sizes[USUAL_DAYS / 2]) / 2;
}

/** The ends of the 80% range at each horizon. `null` when there is not enough history. */
function forecastRanges(history) {
  const forecast = predictFuturePrices(history);
  if (!forecast.length) return null;
  return Object.fromEntries(HORIZONS.map((days) => {
    const { lower, upper } = forecast[days - 1];
    return [days, { lower, upper }];
  }));
}

async function loadStock(symbol) {
  if (!LOADABLE_SYMBOL.test(symbol)) return { status: 'not_found', ...BLANK };
  try {
    const { history, changePercent, splits } = await loadModelHistory(symbol);
    const latest = history.at(-1);
    return {
      status: 'ok',
      price: latest.close,
      changePercent,
      currency: latest.currency,
      asOf: latest.date,
      usualMovePercent: usualMove(history),
      ranges: forecastRanges(history),
      splits: splits ? splitDays(splits, latest) : null,
    };
  } catch (error) {
    // The provider still knows some delisted tickers. Without a price in a year they are gone all the same.
    if (['SYMBOL_NOT_FOUND', 'NO_PRICES'].includes(error.code)) return { status: 'not_found', ...BLANK };
    throw error;
  }
}

export const unavailableStock = (symbol) => ({ symbol, status: 'unavailable', ...BLANK });

/** Expects a normalised symbol. Never rejects: provider trouble is `status: 'unavailable'` and is tried again next time. */
export async function getHomeStock(symbol) {
  try {
    return { symbol, ...await cached(symbol, () => loadStock(symbol), () => CACHE_TTL_MS) };
  } catch (error) {
    console.warn('Stock unavailable for', symbol, error.message);
    return unavailableStock(symbol);
  }
}
