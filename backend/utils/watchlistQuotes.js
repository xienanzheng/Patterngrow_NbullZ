import { dayChange } from './dayChange.js';
import { fetchYahooHistory, normalizeSymbol } from './marketData.js';
import { createRequestCache } from './requestCache.js';
import { LOADABLE_SYMBOL } from './symbolSearch.js';

const CACHE_TTL_MS = 5 * 60_000;
const BLANK = { price: null, changePercent: null, currency: null, asOf: null };

const cached = createRequestCache({ maxEntries: 500 });

async function loadQuote(symbol) {
  if (!LOADABLE_SYMBOL.test(symbol)) return { ...BLANK, status: 'not_found' };
  try {
    const { latest, changePercent } = dayChange(await fetchYahooHistory(symbol, '5d', '1d'));
    if (!latest) throw new Error('No recent price.');
    return {
      price: latest.close,
      changePercent,
      currency: latest.currency,
      asOf: latest.date,
      status: 'ok',
    };
  } catch (error) {
    if (error.code === 'SYMBOL_NOT_FOUND') return { ...BLANK, status: 'not_found' };
    throw error;
  }
}

export const unavailableQuote = (symbol) => ({ symbol, ...BLANK, status: 'unavailable' });

/** Never rejects: provider trouble is `status: 'unavailable'` and is tried again next time. */
export async function getWatchlistQuote(symbol) {
  const ticker = normalizeSymbol(symbol);
  try {
    return { symbol, ...await cached(ticker, () => loadQuote(ticker), () => CACHE_TTL_MS) };
  } catch (error) {
    console.warn('Quote unavailable for', ticker, error.message);
    return unavailableQuote(symbol);
  }
}
