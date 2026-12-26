import { normalizeTicker } from './dashboardState.js';

/** Whether two spellings name the same share: BRK.B and BRK-B do. */
export function sameSymbol(a, b) {
  const symbol = normalizeTicker(a);
  return symbol != null && symbol === normalizeTicker(b);
}

// Up to five letters, an index, or a code with a share class, exchange or currency:
// AAPL, ^GSPC, BRK.B, 7203.T, BTC-USD, ES=F. Not 3M or Coca-Cola.
const TICKER = /^([A-Z]{1,5}|\^[A-Z\d]+|[A-Z\d]+(([.-][A-Z]{1,3})+|=[A-Z]))$/i;

const words = (text) => ` ${(text ?? '').toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim()} `;

/**
 * What Enter does: open `symbol` (with its company `name`, when known), `wait` for the
 * results, or nothing. `results` is null until they have arrived.
 *
 * "apple" and "ford" can be a name or a ticker, so only a ticker in capitals or one from
 * `recents` opens at once. A ticker is never replaced by another stock that only happens
 * to be listed first.
 */
export function enterChoice({ text, results, active = -1, recents = [] }) {
  const typed = text.trim();
  if (!typed) return {};
  const pick = ({ symbol, name = null }) => ({ symbol, name });
  if (results?.[active]) return pick(results[active]);

  const isTyped = (item) => sameSymbol(item.symbol, typed);
  const isTicker = TICKER.test(typed) && normalizeTicker(typed) != null;
  const inCapitals = typed === typed.toUpperCase();
  const ticker = { symbol: normalizeTicker(typed) };
  if (!results) {
    const recent = recents.find(isTyped);
    if (recent) return pick(recent);
    return isTicker && inCapitals ? pick(ticker) : { wait: true };
  }
  const found = (inCapitals && results.find(isTyped))
    || results.find((item) => isTyped(item) || words(item.name).includes(words(typed)))
    || (isTicker ? ticker : results[0]);
  return found ? pick(found) : {};
}

const RECENT_KEY = 'pg:recent:v1';
export const RECENT_LIMIT = 8;

/** The list with this symbol first; the same list when that changes nothing. */
export function addRecent(list, { symbol, name = null }) {
  const known = list.find((item) => item.symbol === symbol);
  const entry = { symbol, name: name ?? known?.name ?? null };
  if (list[0]?.symbol === symbol && list[0].name === entry.name) return list;
  return [entry, ...list.filter((item) => item !== known)].slice(0, RECENT_LIMIT);
}

export function loadRecents() {
  try {
    const stored = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    if (!Array.isArray(stored)) return [];
    return stored.filter((item) => typeof item?.symbol === 'string' && normalizeTicker(item.symbol) === item.symbol)
      .map(({ symbol, name }) => ({ symbol, name: typeof name === 'string' ? name : null }))
      .slice(0, RECENT_LIMIT);
  } catch {
    return [];
  }
}

export function saveRecents(list) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    // Storage is full or blocked: the list still works until the page is closed.
  }
}
