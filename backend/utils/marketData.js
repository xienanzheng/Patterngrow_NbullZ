import { sessionDate } from './backtesting.js';
import { dayChange } from './dayChange.js';
import { getSecFundamentals } from './secFundamentals.js';
import { isUsHoliday } from './tradingDays.js';

export const yahooBase = (process.env.YAHOO_FINANCE_API_BASE ?? 'https://query1.finance.yahoo.com').replace(/\/$/, '');

// Yahoo writes US share classes with a hyphen (BRK-B). Exchange suffixes such as
// .TO or .L keep their dot. Tickers use Yahoo's notation everywhere in the app.
export function normalizeSymbol(raw) {
  return String(raw ?? '').trim().toUpperCase().replace(/^([A-Z]{1,5})\.([AB])$/, '$1-$2');
}

// Twelve Data and Polygon write the same share classes with a dot (BRK.B).
const dottedShareClass = (symbol) => symbol.replace(/^([A-Z]{1,5})-([AB])$/, '$1.$2');

export class SymbolNotFoundError extends Error {
  constructor(symbol) {
    super(`No stock found for "${symbol}". Check the ticker or search by company name.`);
    this.name = 'SymbolNotFoundError';
    this.status = 404;
    this.code = 'SYMBOL_NOT_FOUND';
  }
}

/** The provider answered, and has no price for this period, such as the last day of an index on a holiday. */
class NoPricesError extends Error {
  constructor(symbol) {
    super(`There are no prices for ${symbol} in this period. Try a longer one.`);
    this.name = 'NoPricesError';
    this.status = 404;
    this.code = 'NO_PRICES';
  }
}

const finiteNumber = (value) => {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

// Nothing trades at 0, so a provider's 0 is a price it does not have.
const priceOrNull = (value) => {
  const price = finiteNumber(value);
  return price > 0 ? price : null;
};

// Some exchanges quote in a hundredth of the currency people hold and pay in.
const MINOR_UNITS = { GBp: 'GBP', GBX: 'GBP', ZAc: 'ZAR', ILA: 'ILS' };

/** The whole currency a price quoted in hundredths belongs to; `undefined` for any other currency. */
export const majorCurrency = (currency) => MINOR_UNITS[currency];

/**
 * Mean volume of the `count` bars before the latest one, which may still be trading.
 * `null` unless all of them have a volume.
 */
export function priorAverageVolume(rows, count) {
  const volumes = rows.slice(0, -1).slice(-count).map((row) => finiteNumber(row.volume)).filter((volume) => volume != null);
  return volumes.length === count ? volumes.reduce((sum, volume) => sum + volume, 0) / count : null;
}

const safeDate = (timestamp) => {
  const seconds = finiteNumber(timestamp);
  if (seconds == null) return null;
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
};

export async function fetchJson(url, params) {
  const target = new URL(url);
  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (value == null) return;
      target.searchParams.set(key, value);
    });
  }
  let response;
  try {
    response = await fetch(target, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    // Fetch errors can contain the request URL, including provider API keys.
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    throw new Error(timedOut ? 'Market data request timed out.' : 'Market data provider is unavailable.');
  }
  if (!response.ok) {
    // Never forward upstream response bodies or status text to public routes.
    const error = new Error(`Market data request failed (HTTP ${response.status}).`);
    // Not `status`: routes answer with error.status, and this one belongs to the provider.
    error.upstreamStatus = response.status;
    throw error;
  }
  try {
    return await response.json();
  } catch {
    throw new Error('Market data provider returned invalid JSON.');
  }
}

export async function fetchYahooHistory(rawSymbol, range = '1y', interval = '1d') {
  // Normalised here too: watchlists, alerts and positions saved before this rule hold BRK.B.
  const symbol = normalizeSymbol(rawSymbol);
  // Keep the historical export name for callers while allowing a documented
  // provider as the primary source. A response always comes from one provider.
  const providers = process.env.MARKET_DATA_PROVIDER === 'twelvedata'
    ? [fetchTwelveData, fetchYahooChartHistory]
    : [fetchYahooChartHistory, fetchTwelveData];
  let firstError;
  let notFound;
  for (const provider of providers) {
    try {
      const history = await provider(symbol, range, interval);
      if (history.some((row) => row.close != null)) return history;
      firstError ??= new Error('Market data history is unavailable.');
    } catch (error) {
      if (error instanceof SymbolNotFoundError) notFound = error;
      firstError ??= error;
    }
  }
  // Tickers are in Yahoo's notation, so its "not found" outranks whatever the other provider said.
  throw notFound ?? firstError;
}

// The month, week (its Monday) or session a bar belongs to, by the exchange's own calendar.
function barPeriod(row, interval) {
  const day = sessionDate(row);
  if (interval === '1mo') return day.slice(0, 7);
  if (interval !== '1wk') return day;
  const monday = new Date(`${day}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

function joinBars(first, second) {
  if (second.close == null) return first;
  if (first.close == null) return { ...second, date: first.date };
  // Once a session is over, the week or month already contains it and this row repeats it.
  if (first.close === second.close && first.high >= second.high && first.low <= second.low) return first;
  const both = (field, join) => (first[field] == null || second[field] == null ? null : join(first[field], second[field]));
  return {
    ...first,
    high: both('high', Math.max),
    low: both('low', Math.min),
    close: second.close,
    volume: both('volume', (a, b) => a + b),
  };
}

/** Yahoo sends the latest session as a row of its own, after the day, week or month it belongs to. */
function onePerPeriod(rows, interval) {
  if (!['1d', '1wk', '1mo'].includes(interval)) return rows;
  const bars = new Map();
  for (const row of rows) {
    const period = barPeriod(row, interval);
    const earlier = bars.get(period);
    if (!earlier) bars.set(period, row);
    else if (interval !== '1d') bars.set(period, joinBars(earlier, row));
    else if (row.close != null) {
      // Both rows are the whole day so far, but for some indices the later one has a volume of 0.
      const volume = Math.max(row.volume ?? 0, earlier.volume ?? 0) || (row.volume ?? earlier.volume);
      bars.set(period, { ...row, volume });
    }
  }
  return [...bars.values()];
}

async function fetchYahooChartHistory(symbol, range, interval) {
  const data = await fetchJson(`${yahooBase}/v8/finance/chart/${encodeURIComponent(symbol)}`, {
    // For `max` Yahoo picks its own bar size, often quarters. It keeps the size asked for with any number of years.
    range: range === 'max' ? '100y' : range,
    interval,
    events: 'div,split',
  }).catch((error) => {
    throw error.upstreamStatus === 404 ? new SymbolNotFoundError(symbol) : error;
  });
  const result = data?.chart?.result?.[0];
  if (result?.meta?.symbol && result.timestamp === undefined) throw new NoPricesError(symbol);
  if (!Array.isArray(result?.timestamp) || !result?.indicators?.quote?.[0]) {
    throw new Error('Yahoo Finance history unavailable.');
  }
  const quote = result.indicators.quote[0];
  const closings = new Set([result.meta?.tradingPeriods ?? []].flat(2).map((period) => period.end));
  const history = onePerPeriod(result.timestamp
    // On the short bars of a half day, Yahoo adds one that starts at the close, with a price from after it and no
    // volume. With a volume it is the closing auction.
    .map((time, index) => (closings.has(time) && !quote.volume?.[index] ? null : {
      date: safeDate(time),
      open: priceOrNull(quote.open?.[index]),
      high: priceOrNull(quote.high?.[index]),
      low: priceOrNull(quote.low?.[index]),
      close: priceOrNull(quote.close?.[index]),
      volume: finiteNumber(quote.volume?.[index]),
      source: 'yahoo',
      currency: result.meta?.currency ?? null,
      exchangeTimezone: result.meta?.exchangeTimezoneName ?? null,
      datePrecision: 'timestamp',
    }))
    .filter((row) => row?.date != null)
    // Yahoo has an empty day for some indices on a holiday. It is no gap: nothing was traded.
    .filter((row) => row.close != null || interval !== '1d' || !isUsHoliday(row))
    .sort((a, b) => a.date.localeCompare(b.date)), interval);
  // Yahoo leaves `events` out when the range has none. Twelve Data histories have no `splits`: not known.
  // Neither is enumerable, so the history still compares and serialises as a plain list of bars.
  const splits = Object.values(result.events?.splits ?? {})
    .map(({ date, numerator, denominator }) => ({ date: safeDate(date), ratio: numerator / denominator }))
    .filter((split) => split.date != null && split.ratio > 0 && Number.isFinite(split.ratio));
  return Object.defineProperties(history, {
    splits: { value: splits },
    name: { value: result.meta?.longName ?? result.meta?.shortName ?? null },
  });
}

export async function fetchYahooProfile(symbol) {
  const data = await fetchJson(`${yahooBase}/v10/finance/quoteSummary/${encodeURIComponent(symbol)}`, {
    modules: 'price,summaryProfile',
  });
  const summary = data?.quoteSummary?.result?.[0];
  if (!summary) {
    throw new Error('Yahoo profile unavailable.');
  }
  return {
    price: summary.price ?? {},
    profile: summary.summaryProfile ?? {},
  };
}

export async function fetchQuote(rawSymbol) {
  const symbol = normalizeSymbol(rawSymbol);
  const providers = process.env.MARKET_DATA_PROVIDER === 'twelvedata'
    ? [fetchTwelveQuote, fetchYahooQuote]
    : [fetchYahooQuote, fetchTwelveQuote];
  for (const provider of providers) {
    try {
      const quote = await provider(symbol);
      if (quote) return quote;
    } catch {
      // Every quote provider fails independently; history remains a fallback.
    }
  }
  return quoteFromHistory(symbol, await fetchYahooHistory(symbol, '1mo', '1d'));
}

/** The newest price of a daily history as a quote. */
export function quoteFromHistory(symbol, history) {
  const { latest, previous, changePercent } = dayChange(history);
  if (!latest) throw new Error('Quote not available.');
  return {
    symbol,
    regularMarketPrice: latest.close,
    regularMarketPreviousClose: previous?.close ?? null,
    regularMarketChangePercent: changePercent,
    regularMarketVolume: latest.volume,
    marketCap: null,
    averageDailyVolume10Day: priorAverageVolume(history.slice(0, history.indexOf(latest) + 1), 10),
    source: latest.source,
    asOf: latest.date,
    asOfPrecision: latest.datePrecision,
    currency: latest.currency ?? null,
    exchangeTimezoneName: latest.exchangeTimezone ?? null,
    partial: true,
  };
}

async function fetchYahooQuote(symbol) {
  const data = await fetchJson(`${yahooBase}/v7/finance/quote`, { symbols: symbol });
  const quote = data?.quoteResponse?.result?.[0];
  if (priceOrNull(quote?.regularMarketPrice) == null) return null;
  return {
    ...quote,
    regularMarketPrice: finiteNumber(quote.regularMarketPrice),
    source: 'yahoo',
    asOf: safeDate(quote.regularMarketTime),
    asOfPrecision: 'timestamp',
    currency: quote.currency ?? null,
    partial: false,
  };
}

async function fetchTwelveQuote(symbol) {
  const key = process.env.TWELVE_DATA_API_KEY;
  if (!key) return null;
  const data = await fetchJson('https://api.twelvedata.com/quote', {
    symbol: dottedShareClass(symbol),
    apikey: key,
    interval: '1day',
    volume_time_period: 10,
  });
  if (data?.status === 'error' || priceOrNull(data?.close) == null) return null;
  return {
    symbol: data.symbol ?? symbol,
    shortName: data.name ?? null,
    fullExchangeName: data.exchange ?? null,
    regularMarketPrice: finiteNumber(data.close),
    regularMarketOpen: priceOrNull(data.open),
    regularMarketDayHigh: priceOrNull(data.high),
    regularMarketDayLow: priceOrNull(data.low),
    regularMarketPreviousClose: priceOrNull(data.previous_close),
    regularMarketChange: finiteNumber(data.change),
    regularMarketChangePercent: finiteNumber(data.percent_change),
    regularMarketVolume: finiteNumber(data.volume),
    averageDailyVolume10Day: finiteNumber(data.average_volume),
    fiftyTwoWeekHigh: priceOrNull(data.fifty_two_week?.high),
    fiftyTwoWeekLow: priceOrNull(data.fifty_two_week?.low),
    marketCap: null,
    source: 'twelvedata',
    // timestamp is the daily candle's opening time, not quote freshness.
    asOf: safeDate(data.last_quote_at),
    asOfPrecision: 'timestamp',
    currency: data.currency ?? null,
    partial: false,
  };
}

function chartDerivedFundamentals(history) {
  const valid = history.filter((row) => finiteNumber(row.close) != null);
  const latest = valid.at(-1);
  const highs = valid.map((row) => finiteNumber(row.high)).filter((value) => value != null);
  const lows = valid.map((row) => finiteNumber(row.low)).filter((value) => value != null);
  const averageVolume = priorAverageVolume(valid, 30);
  const observedRangeHigh = highs.length ? Math.max(...highs) : null;
  const observedRangeLow = lows.length ? Math.min(...lows) : null;
  const spanDays = (Date.parse(latest?.date) - Date.parse(valid[0]?.date)) / 86_400_000;
  // A newly listed instrument or truncated provider response is not a 52-week
  // range. Allow for non-trading days at the year boundary, require daily coverage.
  const coversYear = spanDays >= 358 && valid.length >= 200
    && highs.length === valid.length && lows.length === valid.length;

  return {
    currency: latest?.currency ?? null,
    financialCurrency: null,
    marketCapCurrency: null,
    marketCap: null,
    trailingPE: null,
    forwardPE: null,
    trailingEps: null,
    forwardEps: null,
    volume: finiteNumber(latest?.volume),
    averageVolume,
    averageVolumeWindow: averageVolume == null ? null : '30 sessions',
    fiftyTwoWeekHigh: coversYear ? observedRangeHigh : null,
    fiftyTwoWeekLow: coversYear ? observedRangeLow : null,
    observedRangeHigh,
    observedRangeLow,
    beta: null,
    dividendYield: null,
    dividendRate: null,
    profitMargins: null,
    grossMargins: null,
    revenueGrowth: null,
    totalRevenue: null,
    netIncome: null,
    totalDebt: null,
    targetMeanPrice: null,
    quarterlyResults: [],
    partial: true,
    dataSource: latest?.source ?? 'chart',
    asOf: latest?.date ?? null,
    asOfPrecision: latest?.datePrecision ?? null,
  };
}

/** Names the source of every figure that is present. */
function figureSources(fundamentals, sourceOf) {
  return Object.fromEntries(Object.entries(fundamentals)
    .filter(([, value]) => (Array.isArray(value) ? value.length > 0 : typeof value === 'number'))
    .map(([field]) => [field, sourceOf(field)]));
}

const FILED_FIGURES = ['trailingEps', 'totalRevenue', 'netIncome'];

async function chartAndFilingFundamentals(symbol, history) {
  const chart = chartDerivedFundamentals(history);
  const filed = await getSecFundamentals(symbol, {
    price: history.findLast((row) => row.close != null).close,
    currency: chart.currency,
    splits: history.splits,
  });
  const { filing = null, reasons = {}, ...figures } = filed ?? {};
  const currencies = filing ? { financialCurrency: 'USD', marketCapCurrency: 'USD' } : {};
  const fundamentals = { ...chart, ...figures, ...currencies };
  const sources = figureSources(fundamentals, (field) => (FILED_FIGURES.includes(field) ? 'sec' : 'derived'));
  return { ...fundamentals, sources, filing, reasons };
}

export async function fetchPolygonDetails(symbol) {
  const key = process.env.POLYGON_API_KEY;
  if (!key) return null;
  try {
    const data = await fetchJson(
      `https://api.polygon.io/v3/reference/tickers/${encodeURIComponent(dottedShareClass(symbol.toUpperCase()))}`,
      { apiKey: key },
    );
    const r = data?.results;
    if (!r) return null;
    return {
      name:        r.name             ?? null,
      description: r.description      ?? null,
      exchange:    r.primary_exchange  ?? null,
      type:        r.type              ?? null,
      sic:         r.sic_description   ?? null,
      employees:   r.total_employees   ?? null,
      homepage:    r.homepage_url      ?? null,
      listDate:    r.list_date         ?? null,
    };
  } catch {
    return null;
  }
}

export async function fetchFundamentals(rawSymbol) {
  const symbol = normalizeSymbol(rawSymbol);
  let result;
  try {
    const data = await fetchJson(`${yahooBase}/v10/finance/quoteSummary/${encodeURIComponent(symbol)}`, {
      modules: [
        'price',
        'summaryDetail',
        'defaultKeyStatistics',
        'financialData',
        'incomeStatementHistoryQuarterly',
        'cashflowStatementHistoryQuarterly',
        'balanceSheetHistoryQuarterly',
      ].join(','),
    });
    result = data?.quoteSummary?.result?.[0];
    if (!result) throw new Error('Fundamentals unavailable for this symbol.');
  } catch (error) {
    try {
      const history = await fetchYahooHistory(symbol, '1y', '1d');
      if (history.length) return await chartAndFilingFundamentals(symbol, history);
    } catch (historyError) {
      if (historyError.code === 'SYMBOL_NOT_FOUND') throw historyError;
      // Preserve the more actionable quoteSummary error when both sources fail.
    }
    throw error;
  }

  const price = result.price ?? {};
  const sd = result.summaryDetail ?? {};
  const ks = result.defaultKeyStatistics ?? {};
  const fd = result.financialData ?? {};

  // Merge 3 quarterly statement arrays by endDate (most-recent 4 quarters)
  const incomeRows = result.incomeStatementHistoryQuarterly?.incomeStatementHistory ?? [];
  const cashRows   = result.cashflowStatementHistoryQuarterly?.cashflowStatements ?? [];
  const bsRows     = result.balanceSheetHistoryQuarterly?.balanceSheetStatements ?? [];

  const byDate = {};
  const addRow = (arr, pick) => {
    arr.slice(0, 4).forEach((row) => {
      const d = row.endDate?.fmt;
      if (!d) return;
      byDate[d] = { ...byDate[d], date: d, ...pick(row) };
    });
  };
  addRow(incomeRows, (r) => ({
    revenue:    r.totalRevenue?.raw ?? null,
    netIncome:  r.netIncome?.raw    ?? null,
    basicEps:   r.basicEPS?.raw     ?? null,
    grossProfit: r.grossProfit?.raw ?? null,
    ebit:       r.ebit?.raw         ?? null,
  }));
  addRow(cashRows, (r) => ({
    operatingCashFlow: r.totalCashFromOperatingActivities?.raw ?? null,
    capEx:             r.capitalExpenditures?.raw               ?? null,
    freeCashFlow:      r.freeCashflow?.raw                      ?? null,
  }));
  addRow(bsRows, (r) => ({
    cash:             r.cash?.raw                    ?? null,
    totalAssets:      r.totalAssets?.raw             ?? null,
    totalLiabilities: r.totalLiab?.raw               ?? null,
    longTermDebt:     r.longTermDebt?.raw            ?? null,
    shareholderEquity: r.totalStockholderEquity?.raw ?? null,
  }));

  // Sort by date descending (most recent first), take 4
  const quarterlyResults = Object.values(byDate)
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, 4);

  const fundamentals = {
    currency:        price.currency                  ?? null,
    // The accounts (revenue, debt, statement rows) are in the currency the company reports in.
    financialCurrency: fd.financialCurrency          ?? null,
    marketCapCurrency: majorCurrency(price.currency) ?? price.currency ?? null,
    marketCap:       price.marketCap?.raw            ?? null,
    trailingPE:      sd.trailingPE?.raw              ?? null,
    forwardPE:       sd.forwardPE?.raw               ?? null,
    trailingEps:     ks.trailingEps?.raw             ?? null,
    forwardEps:      ks.forwardEps?.raw              ?? null,
    volume:          price.regularMarketVolume?.raw  ?? null,
    averageVolume:   sd.averageVolume?.raw           ?? null,
    averageVolumeWindow: sd.averageVolume?.raw == null ? null : '3 months',
    fiftyTwoWeekHigh: sd.fiftyTwoWeekHigh?.raw      ?? null,
    fiftyTwoWeekLow:  sd.fiftyTwoWeekLow?.raw       ?? null,
    beta:            sd.beta?.raw                    ?? null,
    dividendYield:   sd.dividendYield?.raw           ?? null,
    dividendRate:    sd.dividendRate?.raw            ?? null,
    profitMargins:   fd.profitMargins?.raw           ?? null,
    grossMargins:    fd.grossMargins?.raw            ?? null,
    revenueGrowth:   fd.revenueGrowth?.raw           ?? null,
    totalRevenue:    fd.totalRevenue?.raw            ?? null,
    totalDebt:       fd.totalDebt?.raw               ?? null,
    targetMeanPrice: fd.targetMeanPrice?.raw         ?? null,
    quarterlyResults,
    partial: false,
    dataSource: 'yahoo',
    asOf: safeDate(price.regularMarketTime?.raw),
    asOfPrecision: 'timestamp',
  };
  return { ...fundamentals, sources: figureSources(fundamentals, () => 'yahoo'), filing: null, reasons: {} };
}

const TWELVE_INTERVALS = {
  '1m': ['1min', 60], '5m': ['5min', 300], '15m': ['15min', 900],
  '30m': ['30min', 1800], '60m': ['1h', 3600], '1h': ['1h', 3600],
  '1d': ['1day', 86_400], '1wk': ['1week', 604_800],
  // Using the shortest month safely overestimates monthly bar count.
  '1mo': ['1month', 2_419_200],
};

// These ranges mean trading sessions, not calendar days.
const SESSION_RANGES = { '1d': 1, '5d': 5 };
// Enough calendar days for five sessions around a weekend and a long holiday.
const SESSION_LOOKBACK_DAYS = 10;

function twelveDateWindow(range, intervalSeconds) {
  const end = new Date();
  const start = new Date(end);
  if (range === 'max') return { outputsize: 5000 };
  if (range === 'ytd') {
    start.setUTCMonth(0, 1);
    start.setUTCHours(0, 0, 0, 0);
  } else {
    const match = /^(\d+)(d|mo|y)$/.exec(range);
    if (!match) throw new Error('Unsupported market data range.');
    const amount = Number(match[1]);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1000) {
      throw new Error('Unsupported market data range.');
    }
    if (match[2] === 'd') {
      start.setUTCDate(start.getUTCDate() - (SESSION_RANGES[range] ? SESSION_LOOKBACK_DAYS : amount));
    } else {
      // Clamp month ends (e.g. March 31 minus one month is February 28).
      const day = start.getUTCDate();
      start.setUTCDate(1);
      start.setUTCMonth(start.getUTCMonth() - amount * (match[2] === 'y' ? 12 : 1));
      const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
      start.setUTCDate(Math.min(day, lastDay));
    }
  }
  // Size by interval and calendar duration, not by assumed US trading days.
  // Date bounds prevent an oversized estimate from returning an older range.
  const outputsize = Math.min(5000, Math.ceil((end - start) / (intervalSeconds * 1000)) + 1);
  const precision = intervalSeconds < 86_400 ? 19 : 10;
  return {
    outputsize,
    start_date: start.toISOString().slice(0, precision),
    // Daily and longer bars use exchange dates. Let the provider choose "now"
    // so an exchange already on tomorrow's UTC date keeps its latest session.
    ...(intervalSeconds < 86_400 ? { end_date: end.toISOString().slice(0, precision) } : {}),
  };
}

function twelveBarDate(value, intraday) {
  if (typeof value !== 'string') return null;
  const pattern = intraday ? /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/ : /^\d{4}-\d{2}-\d{2}$/;
  if (!pattern.test(value)) return null;
  // Intraday requests explicitly use UTC. Daily/weekly/monthly values are
  // exchange session dates; midnight UTC encodes the label, not an event time.
  const canonical = intraday ? value.replace(' ', 'T') : `${value}T00:00:00`;
  const date = new Date(`${canonical}Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 19) !== canonical) return null;
  return date.toISOString();
}

async function fetchTwelveData(symbol, range, interval) {
  const key = process.env.TWELVE_DATA_API_KEY;
  if (!key) return [];

  const config = TWELVE_INTERVALS[interval];
  if (!config) throw new Error('Unsupported Twelve Data interval.');
  const [tdInterval, intervalSeconds] = config;
  const window = twelveDateWindow(range, intervalSeconds);
  const data = await fetchJson('https://api.twelvedata.com/time_series', {
    symbol: dottedShareClass(symbol),
    interval: tdInterval,
    ...window,
    apikey: key,
    order: 'asc',
    timezone: 'UTC',
  });
  if (data?.status === 'error' || !Array.isArray(data?.values)) return [];
  const history = onePerPeriod(data.values.map((bar) => ({
    date: twelveBarDate(bar?.datetime, intervalSeconds < 86_400),
    open: priceOrNull(bar?.open),
    high: priceOrNull(bar?.high),
    low: priceOrNull(bar?.low),
    close: priceOrNull(bar?.close),
    volume: finiteNumber(bar?.volume),
    source: 'twelvedata',
    currency: data.meta?.currency ?? null,
    exchangeTimezone: data.meta?.exchange_timezone ?? null,
    datePrecision: intervalSeconds < 86_400 ? 'timestamp' : 'date',
    // A capped result may not cover the full requested range; disclose it.
    historyMayBeTruncated: data.values.length >= 5000,
  }))
    .filter((row) => row.date != null)
    .sort((a, b) => a.date.localeCompare(b.date)), interval);
  if (!SESSION_RANGES[range]) return history;
  const sessions = [...new Set(history.map(sessionDate))].slice(-SESSION_RANGES[range]);
  return history.filter((row) => sessions.includes(sessionDate(row)));
}

export function generateMockHistory(symbol, periods = 200) {
  const seed = Array.from(symbol)
    .reduce((acc, char) => acc + char.charCodeAt(0), 0) % 2147483647;
  const rand = (() => {
    let value = seed || 1;
    return () => {
      value = (value * 16807) % 2147483647;
      return (value - 1) / 2147483646;
    };
  })();

  const endDate = new Date();
  const history = [];
  let price = 100 + rand() * 20;

  for (let i = periods - 1; i >= 0; i -= 1) {
    const date = new Date(endDate);
    date.setDate(date.getDate() - i);
    if (date.getDay() === 0 || date.getDay() === 6) {
      continue; // skip weekends
    }
    const change = (rand() - 0.5) * 2; // [-1,1]
    price = Math.max(5, price * (1 + change * 0.01));
    const high = price * (1 + rand() * 0.01);
    const low = price * (1 - rand() * 0.01);
    const open = price * (1 + (rand() - 0.5) * 0.01);
    const volume = Math.round(2_000_000 + rand() * 4_000_000);
    history.push({
      date: date.toISOString(),
      open,
      high: Math.max(open, high, price),
      low: Math.min(open, low, price),
      close: price,
      volume,
      source: 'synthetic',
    });
  }

  return history;
}
