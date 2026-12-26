import { fetchJson, normalizeSymbol, yahooBase } from './marketData.js';
import { createRequestCache } from './requestCache.js';

const MAX_RESULTS = 8;
const CACHE_TTL_MS = 10 * 60_000;
const TYPES = { EQUITY: 'Stock', ETF: 'ETF', INDEX: 'Index', CRYPTOCURRENCY: 'Crypto' };
// The characters the price routes accept; anything else could be found but not opened.
export const LOADABLE_SYMBOL = /^[A-Z0-9.^=-]{1,20}$/;

const cached = createRequestCache();
const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

export function searchSymbols(q) {
  // Yahoo finds Berkshire for "BRK-B" but not for "brk.b", and ignores capitals otherwise.
  const query = normalizeSymbol(q);
  return cached(query, async () => {
    // Ask for more than we show: futures, options and funds are dropped below.
    const data = await fetchJson(`${yahooBase}/v1/finance/search`, { q: query, quotesCount: 20, newsCount: 0 })
      .catch((error) => {
        if (error.upstreamStatus === 400) return { quotes: [] }; // text Yahoo does not accept as a search
        throw error;
      });
    if (!Array.isArray(data?.quotes)) throw new Error('Symbol search returned an unexpected answer.');
    return data.quotes
      .filter((item) => Object.hasOwn(TYPES, item?.quoteType ?? '') && LOADABLE_SYMBOL.test(item.symbol ?? ''))
      .slice(0, MAX_RESULTS)
      .map((item) => ({
        symbol: item.symbol,
        name: text(item.longname) ?? text(item.shortname),
        exchange: text(item.exchDisp) ?? text(item.exchange),
        type: TYPES[item.quoteType],
      }));
  }, () => CACHE_TTL_MS);
}
