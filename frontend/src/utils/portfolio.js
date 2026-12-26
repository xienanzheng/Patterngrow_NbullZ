// The words and checks of the Portfolio tab.
import { normalizeTicker } from './dashboardState.js';
import { formatDay } from './format.js';

/** The holding as it would be saved, or what is wrong with the form. */
export function readHolding({ symbol, shares, costBasis, openedAt }) {
  const ticker = normalizeTicker(symbol);
  if (!ticker) return { problem: 'Enter a ticker.' };
  if (!(Number(shares) > 0) || !(Number(costBasis) > 0)) return { problem: 'Enter the number of shares and what one cost, both above zero.' };
  return { holding: { symbol: ticker, shares: Number(shares), costBasis: Number(costBasis), openedAt: openedAt || undefined } };
}

/** What the totals in US dollars do not count. */
export function totalsNotes({ unpricedCount = 0, excludedFromTotals = 0 }) {
  const count = (number) => `${number} ${number === 1 ? 'holding' : 'holdings'}`;
  return [
    excludedFromTotals ? `${count(excludedFromTotals)} in another currency ${excludedFromTotals === 1 ? 'is' : 'are'} not in these totals.` : null,
    unpricedCount ? `${count(unpricedCount)} ${unpricedCount === 1 ? 'has' : 'have'} no price right now. ${unpricedCount === 1 ? 'Its' : 'Their'} cost is counted, but the value and the gain leave ${unpricedCount === 1 ? 'it' : 'them'} out.` : null,
  ].filter(Boolean);
}

/** The server writes the day of a split as 2026-08-31. */
export const splitText = (notice) => notice.replace(/\d{4}-\d{2}-\d{2}/g, formatDay);
