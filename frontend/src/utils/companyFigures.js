import { formatChange, formatCompact, formatDay, formatLargeMoney, formatNumber, formatPrice, NO_VALUE } from './format.js';

const ACCOUNTS = ['marketCap', 'trailingPE', 'trailingEps', 'totalRevenue', 'netIncome'];
const SHORT_NAMES = {
  marketCap: 'market cap', trailingPE: 'P/E', trailingEps: 'earnings per share', totalRevenue: 'revenue', netIncome: 'net income',
  fiftyTwoWeekLow: '52-week range', volume: 'volume', averageVolume: 'average volume', forwardPE: 'forward P/E', forwardEps: 'expected earnings per share',
  beta: 'beta', dividendRate: 'dividend', revenueGrowth: 'revenue growth', grossMargins: 'gross margin', profitMargins: 'net margin',
  totalDebt: 'total debt', targetMeanPrice: 'analyst price target',
};

// The server gives a cause only for what it looked up in a company report.
const NOT_GIVEN = 'The data source did not give this figure.';
const NONE_GIVEN = 'The data source did not give these figures.';

const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const are = (names) => (names.length === 1 ? 'is' : 'are');

/** Where the figures come from: the report, that report with the price, the price history, or Yahoo. */
function origin(data) {
  const from = (keep) => Object.keys(SHORT_NAMES)
    .filter((key) => data[key] != null && keep(data.sources?.[key], key)).map((key) => SHORT_NAMES[key]);
  const { filing } = data;
  const reported = from((source) => source === 'sec');
  const priced = from((source, key) => source === 'derived' && ACCOUNTS.includes(key));
  const history = from((source, key) => source === 'derived' && !ACCOUNTS.includes(key));
  const yahoo = from((source) => source === 'yahoo');
  const line = (names, text, more) => (names.length ? [{ text: `${sentence(list(names))} ${are(names)} ${text}.`, ...more }] : []);
  return [
    ...line(reported, filing
      ? `from the ${filing.form} for the period to ${formatDay(filing.periodEnd)}, filed ${formatDay(filing.filed)}`
      : 'from the company\'s report', { url: /^https:\/\//.test(filing?.url) ? filing.url : null }),
    ...line(priced, 'worked out from that report and the current price'),
    ...line(history, 'worked out from the price history'),
    ...line(yahoo, 'from Yahoo Finance'),
  ];
}

/**
 * The company figures as text. `figures` always show, each blank one with its cause in `note`, `more`
 * only when they exist, `missing` names the rest, and `reason` is the one cause that all accounts share.
 */
export function companyView(data) {
  const found = data && [...Object.keys(SHORT_NAMES), 'fiftyTwoWeekHigh'].some((key) => data[key] != null);
  if (!found) return { empty: true, figures: [], more: [], missing: [], origin: [], reason: null };

  const { currency, financialCurrency, marketCapCurrency, reasons = {} } = data;
  // A foreign company's receipt trades in dollars while its accounts are not: per-share figures could be either.
  const perShare = financialCurrency && financialCurrency !== currency ? null : currency;
  const range = [data.fiftyTwoWeekLow, data.fiftyTwoWeekHigh];
  const hasRange = range.every((price) => price != null);
  const growth = (value) => formatChange(value == null ? null : value * 100);
  const percent = (value) => (value == null ? NO_VALUE : `${formatNumber(value * 100, 1)}%`);

  const cause = (key) => (data[key] == null ? reasons[key] ?? NOT_GIVEN : null);
  const causes = new Set(ACCOUNTS.map(cause));
  const shared = causes.size === 1 ? [...causes][0] : null;
  const reason = shared === NOT_GIVEN ? NONE_GIVEN : shared;
  const figure = (key, label, value) => ({ key, label, value, note: cause(key) });

  const optional = [
    figure('volume', 'Volume, latest session', formatCompact(data.volume)),
    figure('averageVolume', `Average volume${data.averageVolumeWindow ? `, ${data.averageVolumeWindow}` : ''}`, formatCompact(data.averageVolume)),
    figure('forwardPE', 'P/E on expected earnings', formatNumber(data.forwardPE)),
    figure('forwardEps', 'Expected earnings per share', formatPrice(data.forwardEps, perShare)),
    figure('beta', 'Beta', formatNumber(data.beta)),
    figure('dividendRate', 'Dividend per year', `${formatPrice(data.dividendRate, perShare)}${data.dividendYield == null ? '' : ` (${percent(data.dividendYield)})`}`),
    figure('revenueGrowth', 'Revenue growth', growth(data.revenueGrowth)),
    figure('grossMargins', 'Gross margin', percent(data.grossMargins)),
    figure('profitMargins', 'Net margin', percent(data.profitMargins)),
    figure('totalDebt', 'Total debt', formatLargeMoney(data.totalDebt, financialCurrency)),
    figure('targetMeanPrice', 'Average analyst price target', formatPrice(data.targetMeanPrice, currency)),
  ];
  return {
    empty: false,
    figures: [
      ...(reason ? [] : [
        figure('marketCap', 'Market cap', formatLargeMoney(data.marketCap, marketCapCurrency)),
        figure('trailingPE', 'P/E, last 12 months', formatNumber(data.trailingPE)),
        figure('trailingEps', 'Earnings per share, last 12 months', formatPrice(data.trailingEps, perShare)),
        figure('totalRevenue', 'Revenue, last 12 months', formatLargeMoney(data.totalRevenue, financialCurrency)),
        figure('netIncome', 'Net income, last 12 months', formatLargeMoney(data.netIncome, financialCurrency)),
      ]),
      {
        key: 'range',
        label: '52-week range',
        value: hasRange ? range.map((price) => formatPrice(price, currency)).join(' to ') : NO_VALUE,
        note: hasRange ? null : 'Needs a year of daily prices.',
      },
    ],
    more: optional.filter(({ key }) => data[key] != null),
    missing: optional.filter(({ key }) => data[key] == null).map(({ key }) => SHORT_NAMES[key]),
    origin: origin(data),
    reason,
  };
}

/** The answer after a failed load. Figures the same stock already had stay; `error` says they were not refreshed. */
export function afterFailure(previous, { symbol, request }) {
  const kept = previous?.symbol === symbol && !companyView(previous.data).empty;
  return { symbol, request, data: kept ? previous.data : null, error: true };
}

/**
 * The answer after a load. Accounts the same stock already had stay, as after a failed load, while the SEC cannot be
 * read, and when they came from Yahoo and this time it gave only prices (`partial`).
 */
export function afterAnswer(previous, { symbol, request }, data) {
  const had = (source) => previous?.symbol === symbol
    && ACCOUNTS.some((key) => previous.data?.[key] != null && (!source || previous.data.sources?.[key] === source));
  const pricesOnly = data?.partial && ACCOUNTS.every((key) => data[key] == null);
  const lost = (data?.filingsUnavailable && had()) || (pricesOnly && had('yahoo'));
  return lost ? afterFailure(previous, { symbol, request }) : { symbol, request, data };
}
