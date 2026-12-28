import { normalizeResearchSymbol, workspaceQuery } from './researchWorkspace.js';

export const DASHBOARD_PATH = '/dashboard';

export const DASHBOARD_TABS = [
  { id: 'home', label: 'My page' },
  { id: 'overview', label: 'Stock' },
  { id: 'watchlist', label: 'Watchlist' },
  { id: 'metadata', label: 'Metadata Explorer' },
  { id: 'advanced', label: 'Advanced Lab' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'portfolio', label: 'Portfolio' },
  { id: 'trading', label: 'Trading' },
  { id: 'assistant', label: 'AI Assistant' },
];

// The tab the keyboard focus goes to, or null when the key does not move along the row.
export function nextTab(tabs, current, key) {
  const at = tabs.findIndex((tab) => tab.id === current);
  const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[key];
  return to === undefined ? null : tabs[(to + tabs.length) % tabs.length].id;
}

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
  { label: '20-bar moving average', value: 'sma' },
  { label: 'RSI', value: 'rsi' },
  { label: 'MACD', value: 'macd' },
  { label: 'Bollinger bands', value: 'bollinger' },
  { label: 'Stochastic', value: 'stochastic' },
  { label: 'VWAP', value: 'vwap' },
];
export const MAX_INDICATORS = 4;

// What the simulated trading can follow. `bars` is the fewest it can give a signal on.
export const STRATEGIES = [
  { value: 'sma', label: '20-bar moving average', bars: 21, rule: 'Buys when the price crosses above its average, sells when it crosses below.' },
  { value: 'rsi', label: 'RSI', bars: 15, rule: 'Buys while RSI is under 30, sells while it is over 70.' },
  { value: 'macd', label: 'MACD', bars: 35, rule: 'Buys when MACD crosses above its signal line, sells when it crosses below.' },
  { value: 'bollinger', label: 'Bollinger bands', bars: 20, rule: 'Buys below the lower band, sells above the upper band.' },
  { value: 'stochastic', label: 'Stochastic', bars: 17, rule: 'Buys when %K crosses above %D under 20, sells when it crosses below %D over 80.' },
  { value: 'ensemble', label: 'Weighted vote of all six', bars: 34, rule: 'Buys when the signal score reaches +0.30, sells when it falls to −0.30.' },
];

// How much each indicator counts in the score. The server scales them to add up to 1.
export const DEFAULT_WEIGHTS = { sma: 20, rsi: 20, macd: 20, bollinger: 15, stochastic: 15, adx: 10 };

export const DASHBOARD_DEFAULTS = {
  tab: 'home',
  symbol: 'AAPL',
  range: '1y',
  selectedIndicators: ['sma', 'bollinger'],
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

// What the sign-in page of a broker led to, or null. The addresses built below never have it, so it is told once.
export function readSignIn(search) {
  const params = new URLSearchParams(search);
  const result = params.get('signin');
  return result ? { broker: params.get('broker'), result } : null;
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

// Where sign-in returns to: the dashboard address that asked for it, and nothing else from the link.
export function returnUrl(search) {
  const wanted = parseDashboardUrl(search ?? '');
  return Object.values(wanted).some(Boolean) ? buildDashboardUrl(wanted) : DASHBOARD_PATH;
}

// Market research for the stock and period of a dashboard address. A period it does not have becomes a year.
export function researchUrl(search) {
  const { symbol, range } = parseDashboardUrl(search ?? '');
  return symbol ? `/research?${workspaceQuery({ symbol, range })}` : '/research';
}

const RETURN_KEY = 'pg:return:v1';

// Google sends the browser back to a fixed address, so the wanted one waits in this tab.
export function rememberReturn(search) {
  try {
    sessionStorage.setItem(RETURN_KEY, search);
  } catch { /* storage is off: sign-in then opens the plain dashboard */ }
}

export function takeReturn() {
  let search = null;
  try {
    search = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
  } catch { /* as above */ }
  return returnUrl(search);
}

// The link beats saved preferences, and saved preferences beat defaults.
// `preferences` is the row the API returns, so its values are checked before use.
export function mergeInitialState({ url, preferences, defaults }) {
  const saved = preferences ?? {};
  const savedRange = CHART_PERIODS.some((period) => period.range === saved.last_range) ? saved.last_range : null;
  const savedIndicators = Array.isArray(saved.selected_indicators) ? saved.selected_indicators : null;
  const knownIndicators = [...new Set(savedIndicators)]
    .filter((id) => INDICATORS.some((item) => item.value === id)).slice(0, MAX_INDICATORS);
  const wantsNone = savedIndicators?.length === 0; // every line switched off
  return {
    // An old link has a stock and no tab.
    tab: url.tab ?? (url.symbol || url.range ? 'overview' : defaults.tab),
    symbol: url.symbol ?? normalizeTicker(saved.last_symbol) ?? defaults.symbol,
    range: url.range ?? savedRange ?? defaults.range,
    selectedIndicators: knownIndicators.length || wantsNone ? knownIndicators : defaults.selectedIndicators,
    initialCapital: parseCapital(saved.initial_capital) ?? defaults.initialCapital,
  };
}

// While neither the account nor this browser has a choice.
export const ACCOUNT_DEFAULTS = { horizonDays: 20, secondOpinion: true, strategy: STRATEGIES[0].value, scoreWeights: DEFAULT_WEIGHTS };

const isStrategy = (value) => STRATEGIES.some((strategy) => strategy.value === value);
const known = (values) => Object.fromEntries(Object.entries(values).filter(([, value]) => value != null));

/**
 * The settings that follow the account. What it has saved beats what this browser remembers, and that beats the
 * defaults. `toGive` is what the account lacked when it was read and this browser has. A default is never in it, because
 * no reader chose it.
 */
export function mergeAccountSettings({ preferences, browser }) {
  const saved = preferences ?? {};
  const account = known({
    horizonDays: saved.horizon_days,
    secondOpinion: saved.second_opinion,
    strategy: isStrategy(saved.strategy) ? saved.strategy : null,
    scoreWeights: saved.score_weights,
  });
  const remembered = known(browser);
  return {
    settings: { ...ACCOUNT_DEFAULTS, ...remembered, ...account },
    toGive: Object.fromEntries(Object.entries(remembered).filter(([name]) => !(name in account))),
  };
}

// My page has a stock and a period in its address and shows neither, and Back can lead there from another stock.
// So only what was last `opened` on another tab is loaded, and nothing before that (null).
export function stockToLoad(opened, { tab, symbol, range }) {
  const same = opened?.symbol === symbol && opened.range === range;
  return { opened: same || tab === 'home' ? opened : { symbol, range }, wanted: same || tab !== 'home' };
}

// Saving before the stored values are known would replace them with defaults.
export function shouldSavePreferences({ loaded, applied }) {
  return Boolean(loaded && applied);
}

/**
 * What the next save sends, or null when nothing is new. `prefs` goes with every save, and `last` is what the last one
 * had of it. `pending` holds the settings that follow the account and that no successful save has had yet. Once one had
 * them they are not sent again: another browser can have changed them since.
 */
export function preferencesToSave({ prefs, pending, last }) {
  const nothingNew = Object.keys(pending).length === 0 && JSON.stringify(prefs) === JSON.stringify(last);
  return nothingNew ? null : { ...pending, ...prefs };
}

const SIGN_OUT_WAIT_MS = 2000;

/** Signs out when the save on its way has its answer, or after two seconds. Signing out ends the session that it needs. */
export async function signOutAfter(saving, signOut) {
  await Promise.race([saving, new Promise((resolve) => { setTimeout(resolve, SIGN_OUT_WAIT_MS); })]);
  await signOut();
}

/** What is still pending after a save of `sent` succeeded: only what was changed again while it ran. */
export function stillPending(pending, sent) {
  return Object.fromEntries(Object.entries(pending).filter(([name, value]) => value !== sent[name]));
}

/**
 * Whether the account can hold the settings that follow it, from the answer to loading or saving the preferences. Before
 * backend/sql/my_page.sql has been run the row lacks them, and a save with them is `notSetUp`. Without a row it is not
 * known: null.
 */
export function accountKeeps(answer) {
  if (answer?.notSetUp) return false;
  return answer?.preferences ? 'horizon_days' in answer.preferences : null;
}

export const NOT_KEPT = 'This site cannot keep all of these in your account yet. The strategy and the second opinion stay in this browser. How far to look ahead and the score weights last until you reload the page.';

// A ticker that was not found must not become the one the page opens with.
export function lastLoadedSymbol(result) {
  return normalizeTicker(result?.payload?.symbol) ?? undefined;
}

// Two settings are also kept in this browser, for when the account cannot be read or cannot hold them yet. Several people
// can sign in here, so each choice is stored under the ID of the account that made it.
const choiceKey = (key, userId) => `${key}:${userId}`;

export function loadChoice(key, userId) {
  try {
    // From before the ID was stored. Nobody knows whose it is, so the first account to sign in gets it.
    const unnamed = localStorage.getItem(key);
    if (unnamed != null) {
      localStorage.setItem(choiceKey(key, userId), unnamed);
      localStorage.removeItem(key);
    }
    return localStorage.getItem(choiceKey(key, userId));
  } catch {
    return null;
  }
}

export function saveChoice(key, userId, value) {
  try {
    localStorage.setItem(choiceKey(key, userId), value);
  } catch {
    // Storage is full or blocked: the choice still holds until the page is closed.
  }
}

const STRATEGY_KEY = 'pg:strategy:v1';

/** Null when this account chose none in this browser. */
export function loadStrategy(userId) {
  const saved = loadChoice(STRATEGY_KEY, userId);
  return isStrategy(saved) ? saved : null;
}

export const saveStrategy = (userId, strategy) => saveChoice(STRATEGY_KEY, userId, strategy);

export function parseCapital(value) {
  const amount = Number(value);
  return amount > 0 && amount <= MAX_CAPITAL ? amount : null;
}

// Why the figures could not be loaded, for the reader. A request that never got an answer has no status.
export function loadProblem({ message, code, status }) {
  if (code === 'PROVIDER_UNAVAILABLE') return 'The price provider is not answering right now.';
  return status == null ? 'The server could not be reached. Check your connection.' : message;
}

// Decides what the page may show. `result` is the last answer and `failure` the
// last error, each filed under the key of the request it belongs to.
export function selectInsightsView({ result, failure, requestKey, symbol }) {
  const payload = result && normalizeTicker(result.payload?.symbol) === symbol ? result.payload : null;
  const answered = result?.key === requestKey;
  const error = failure?.key === requestKey ? failure : null;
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

// The forecast has one point per trading day, whatever bars the chart shows. Its last day always stays: the card
// gives the range of that day too.
const TRADING_DAYS_PER_BAR = { '1d': 1, '1wk': 5, '1mo': 21 };

export function forecastForInterval(points, interval) {
  const step = TRADING_DAYS_PER_BAR[interval];
  if (!step || !Array.isArray(points)) return [];
  return points.filter((point, index) => (index + 1) % step === 0 || point === points.at(-1));
}

// Stored sizes are finer than the three choices: Mega is over $10B, Micro is under $2B.
const MARKET_CAP_GROUPS = { large: ['mega', 'large'], mid: ['mid'], small: ['small', 'micro'] };

export function matchesMarketCapBucket(stored, selected) {
  if (!selected) return true;
  return MARKET_CAP_GROUPS[selected].includes(String(stored ?? '').trim().toLowerCase());
}
