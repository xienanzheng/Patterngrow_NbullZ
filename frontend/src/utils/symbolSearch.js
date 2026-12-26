import { normalizeTicker } from './dashboardState.js';

/** Whether two spellings name the same share: BRK.B and BRK-B do. */
export function sameSymbol(a, b) {
  const symbol = normalizeTicker(a);
  return symbol != null && symbol === normalizeTicker(b);
}

// Up to five letters, or something no company name contains: BRK.B, ^GSPC, 7203.T.
const looksLikeTicker = (text) => /^[A-Z]{1,5}$/i.test(text) || /[\d.^=-]/.test(text);

/**
 * What Enter does: open `symbol`, `wait` for the results of a name, or nothing.
 * `results` is null until they have arrived. A ticker opens at once, and is never
 * replaced by another stock that only happens to be listed first.
 */
export function enterChoice({ text, results, active = -1 }) {
  const typed = text.trim();
  if (!typed) return {};
  if (results?.[active]) return { symbol: results[active].symbol };
  const ticker = normalizeTicker(typed);
  if (ticker && results?.some((item) => sameSymbol(item.symbol, ticker))) return { symbol: ticker };
  const named = results?.find((item) => item.name?.toLowerCase().split(/[^\p{L}\d]+/u).includes(typed.toLowerCase()));
  if (named) return { symbol: named.symbol };
  if (ticker && looksLikeTicker(typed)) return { symbol: ticker };
  if (!results) return { wait: true };
  return results.length ? { symbol: results[0].symbol } : {};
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
