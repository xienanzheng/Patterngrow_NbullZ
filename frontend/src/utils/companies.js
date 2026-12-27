// The list of companies by sector, region and size.
import { matchesMarketCapBucket } from './dashboardState.js';

export const NO_FILTERS = { text: '', sector: '', region: '', size: '', volatility: '', style: '', since: '' };

export const SIZES = [
  { value: 'large', label: 'Large, over $10B' },
  { value: 'mid', label: 'Medium, $2B to $10B' },
  { value: 'small', label: 'Small, under $2B' },
];

/** A stored row in the words of the page. The stored "prototype score" was typed in by hand and is left out. */
export function companyRow(row) {
  if (!row) return null;
  return {
    symbol: row.symbol,
    name: row.name ?? null,
    sector: row.sector ?? null,
    industry: row.industry_group ?? row.sector ?? null,
    region: row.region ?? null,
    size: row.market_cap_bucket ?? null,
    volatility: row.risk_bucket?.replace(/ volatility$/i, '') ?? null,
    styles: row.style_factors ?? [],
    listed: row.ipo_year ?? null,
    note: row.evidence ?? null,
  };
}

// The list writes BRK.B and the rest of the site BRK-B.
const plain = (text) => text.toLowerCase().replaceAll('.', '-');

/** The rows that fit every filter that is set, by ticker. */
export function filterCompanies(rows, { text, sector, region, size, volatility, style, since }) {
  const words = plain(text.trim());
  return rows
    .filter((row) => (!words || plain(`${row.symbol} ${row.name ?? ''}`).includes(words))
      && (!sector || row.sector === sector)
      && (!region || row.region === region)
      && (!volatility || row.volatility === volatility)
      && (!style || row.styles.includes(style))
      && (!since || row.listed >= Number(since))
      && matchesMarketCapBucket(row.size, size))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/** The different values of one fact in the list, for its filter. */
export const choicesOf = (rows, key) => [...new Set(rows.flatMap((row) => row[key] ?? []))].sort();
