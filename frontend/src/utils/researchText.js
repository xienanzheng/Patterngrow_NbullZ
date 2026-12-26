// The words of the research page.
import { formatDay } from './format.js';

export const RESEARCH_PERIODS = [
  { label: '1M', range: '1mo' }, { label: '3M', range: '3mo' }, { label: '6M', range: '6mo' }, { label: '1Y', range: '1y' }, { label: '2Y', range: '2y' },
];

// The ids are those of the address and of saved views.
export const RESEARCH_TABS = [
  { id: 'price', label: 'Price' },
  { id: 'compare', label: 'Compare' },
  { id: 'fundamentals', label: 'Company figures' },
  { id: 'sources', label: 'Sources' },
];

/** The last close and the one before it, in the shape of a quote. */
export function lastClose(history) {
  return {
    regularMarketPrice: history.at(-1)?.close ?? null,
    regularMarketPreviousClose: history.at(-2)?.close ?? null,
  };
}

/** Which day the prices of the funds are from. */
export function overviewNote({ sessionDates = [], unverifiedSessionSymbols: unknown = [] }) {
  if (sessionDates.length === 1 && !unknown.length) return `Prices of ${formatDay(sessionDates[0].date)}.`;
  if (!sessionDates.length) return 'The day of these prices is not known.';
  return [
    'Prices are not all of the same day.',
    ...sessionDates.map(({ date, symbols }) => `${formatDay(date)}: ${symbols.join(', ')}.`),
    unknown.length ? `Day not known: ${unknown.join(', ')}.` : '',
  ].filter(Boolean).join(' ');
}

const MIN_RETURNS = 20;

/** Two price histories side by side: the `rows` to draw, or `missing`, and what to know about them. */
export function comparisonView({ symbol, benchmark, comparison }) {
  const { series = [], sample = {}, metadata = {}, quality = {} } = comparison;
  const pair = `${symbol} and ${benchmark}`;
  if (quality.status === 'unavailable' || !sample.commonSessions) {
    return { title: pair, missing: `${pair} have no trading day in common in this period.`, rows: [], notes: [] };
  }
  return {
    title: `${pair}, ${formatDay(sample.startDate)} to ${formatDay(sample.endDate)}`,
    missing: null,
    rows: series.filter((row) => row.date >= sample.startDate),
    notes: [
      `They share ${sample.commonSessions} trading days.`,
      metadata.currencyMatch === true ? null
        : metadata.currencyMatch === false
          ? `${symbol} is in ${metadata.symbolCurrency} and ${benchmark} in ${metadata.benchmarkCurrency}. Changes in the exchange rate are not part of this.`
          : 'The currency of one of the two is not known, so exchange rates may distort this.',
      sample.pairedReturns < MIN_RETURNS
        ? `Correlation, beta and tracking error need ${MIN_RETURNS} shared daily changes; there are ${sample.pairedReturns}.` : null,
      quality.truncated ? 'Only the last 520 days are compared.' : null,
    ].filter(Boolean),
  };
}

/** For example "AAPL and SPY, 1Y, compare". */
export function savedViewName({ symbol, benchmark, range, view }) {
  const period = RESEARCH_PERIODS.find((item) => item.range === range)?.label;
  const tab = RESEARCH_TABS.find((item) => item.id === view).label.toLowerCase();
  if (view === 'compare') return `${symbol} and ${benchmark}, ${period}, ${tab}`;
  return view === 'price' ? `${symbol}, ${period}, ${tab}` : `${symbol}, ${tab}`;
}
