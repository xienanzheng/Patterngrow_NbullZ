import { normalizeResearchSymbol } from './researchWorkspace.js';

export const DASHBOARD_PATH = '/dashboard';

export const DASHBOARD_TABS = [
  { id: 'overview', label: 'Market Overview' },
  { id: 'watchlist', label: 'Watchlist' },
  { id: 'metadata', label: 'Metadata Explorer' },
  { id: 'advanced', label: 'Advanced Lab' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'portfolio', label: 'Portfolio' },
  { id: 'trading', label: 'Trading' },
  { id: 'assistant', label: 'AI Assistant' },
];

export const CHART_PERIODS = [
  { label: '1D', range: '1d', interval: '5m' },
  { label: '5D', range: '5d', interval: '15m' },
  { label: '1M', range: '1mo', interval: '1d' },
  { label: '3M', range: '3mo', interval: '1d' },
  { label: '6M', range: '6mo', interval: '1d' },
  { label: '1Y', range: '1y', interval: '1d' },
  { label: '5Y', range: '5y', interval: '1wk' },
  { label: 'ALL', range: 'max', interval: '1mo' },
];

export const INDICATORS = [
  { label: 'Simple Moving Average', value: 'sma' },
  { label: 'Relative Strength Index', value: 'rsi' },
  { label: 'MACD', value: 'macd' },
  { label: 'Bollinger Bands', value: 'bollinger' },
  { label: 'Stochastic Oscillator', value: 'stochastic' },
  { label: 'VWAP', value: 'vwap' },
  { label: 'Weighted vote (all six)', value: 'ensemble' },
];
export const MAX_INDICATORS = 4;

export const FORECAST_MODELS = [
  { label: 'Drift (mean return)', value: 'drift', description: 'Assumes returns continue at their historical average. Fast, interpretable.' },
  { label: 'Autoregressive (AR)', value: 'ar', description: 'Uses recent return patterns to project forward. Good for momentum-driven stocks.' },
  { label: 'Monte Carlo (GBM)', value: 'montecarlo', description: 'Simulates 300 random price paths. Shows a range of possible outcomes, not a single line.' },
];

export const DASHBOARD_DEFAULTS = {
  tab: 'overview',
  symbol: 'AAPL',
  range: '1y',
  selectedIndicators: ['sma', 'bollinger'],
  forecastModel: 'drift',
  initialCapital: 10000,
};

// Same limit as the /insights route.
export const MAX_CAPITAL = 1_000_000_000;

export function normalizeTicker(raw) {
  return normalizeResearchSymbol(raw, null);
}

export function intervalForRange(range) {
  return CHART_PERIODS.find((period) => period.range === range)?.interval ?? '1d';
}

// null means "not in the link, or not usable": the caller decides what to use instead.
export function parseDashboardUrl(search) {
  const params = new URLSearchParams(search);
  const tab = params.get('tab');
  const range = params.get('range');
  return {
    tab: DASHBOARD_TABS.some((item) => item.id === tab) ? tab : null,
    symbol: normalizeTicker(params.get('symbol')),
    range: CHART_PERIODS.some((period) => period.range === range) ? range : null,
  };
}

// Leaves out the parts that are not known yet.
export function buildDashboardUrl({ tab, symbol, range }) {
  const known = Object.entries({ tab, symbol, range }).filter(([, value]) => value != null);
  return `${DASHBOARD_PATH}?${new URLSearchParams(known)}`;
}

// The address after the user changes one part of it. Never fills in defaults: the
// address beats saved settings, so a default written here would replace them.
export function changeDashboardUrl(search, change) {
  return buildDashboardUrl({ ...parseDashboardUrl(search), ...change });
}

// The link beats saved preferences, and saved preferences beat defaults.
// `preferences` is the row the API returns, so its values are checked before use.
export function mergeInitialState({ url, preferences, defaults }) {
  const saved = preferences ?? {};
  const savedRange = CHART_PERIODS.some((period) => period.range === saved.last_range) ? saved.last_range : null;
  const savedIndicators = Array.isArray(saved.selected_indicators)
    ? [...new Set(saved.selected_indicators)].filter((id) => INDICATORS.some((item) => item.value === id)).slice(0, MAX_INDICATORS)
    : [];
  return {
    tab: url.tab ?? defaults.tab,
    symbol: url.symbol ?? normalizeTicker(saved.last_symbol) ?? defaults.symbol,
    range: url.range ?? savedRange ?? defaults.range,
    selectedIndicators: savedIndicators.length ? savedIndicators : defaults.selectedIndicators,
    forecastModel: FORECAST_MODELS.some((model) => model.value === saved.forecast_model)
      ? saved.forecast_model : defaults.forecastModel,
    initialCapital: parseCapital(saved.initial_capital) ?? defaults.initialCapital,
  };
}

// Saving before the stored values are known would replace them with defaults.
export function shouldSavePreferences({ loaded, applied }) {
  return Boolean(loaded && applied);
}

export function parseCapital(value) {
  const amount = Number(value);
  return amount > 0 && amount <= MAX_CAPITAL ? amount : null;
}

// Decides what the page may show. `result` is the last answer and `failure` the
// last error, each filed under the key of the request it belongs to.
export function selectInsightsView({ result, failure, requestKey, symbol }) {
  const payload = result && normalizeTicker(result.payload?.symbol) === symbol ? result.payload : null;
  const answered = result?.key === requestKey;
  const error = failure?.key === requestKey ? failure.message : null;
  return { payload, loading: !answered && !error, dimmed: Boolean(payload) && !answered, error };
}

// The prices to compare with, and what the page says about them. `answer` is the last
// one received, filed under its request and the symbol and bars it is for. Its line stays
// while the same prices are asked for again, but never beside bars of another period.
export function selectCompareView({ answer, request, compareSymbol, symbol, payload }) {
  if (!compareSymbol) return { history: null, message: '' };
  if (compareSymbol === symbol) return { history: null, message: `${symbol} is already on the chart.` };
  const fits = answer?.symbol === compareSymbol && answer.range === payload?.range && answer.interval === payload?.interval;
  return {
    history: (fits && answer.history) || null,
    message: answer?.request === request ? answer.error ?? '' : `Loading ${compareSymbol}…`,
  };
}

// The forecast has one point per trading day, whatever bars the chart shows.
const TRADING_DAYS_PER_BAR = { '1d': 1, '1wk': 5, '1mo': 21 };

export function forecastForInterval(points, interval) {
  const step = TRADING_DAYS_PER_BAR[interval];
  if (!step || !Array.isArray(points)) return [];
  return points.filter((_point, index) => (index + 1) % step === 0);
}

// Stored sizes are finer than the three choices: Mega is over $10B, Micro is under $2B.
const MARKET_CAP_GROUPS = { large: ['mega', 'large'], mid: ['mid'], small: ['small', 'micro'] };

export function matchesMarketCapBucket(stored, selected) {
  if (!selected) return true;
  return MARKET_CAP_GROUPS[selected].includes(String(stored ?? '').trim().toLowerCase());
}
