import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useUserPreferences } from '../hooks/useUserPreferences';
import { ResponsiveContainer, LineChart, Line, BarChart, Bar, Cell, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import WatchlistTable from './WatchlistTable';
import PriceChart from './PriceChart';
import AdvancedBacktest from './AdvancedBacktest';
import AlertsPanel from './AlertsPanel';
import MiniAssistant from './MiniAssistant';
import RegimePanel from './RegimePanel';
import PortfolioPanel from './PortfolioPanel';
import BrokerPanel from './BrokerPanel';
import FundamentalsCard from './FundamentalsCard';
import MarketResearchPanel from './MarketResearchPanel';
import RatingAuditPanel from './RatingAuditPanel';
import MetadataExplorer from './MetadataExplorer';
import { createLatestRequestGate, getAccountability, getHistory, getInsights, getNews } from '../services/api';
import AlgoExplainer from './AlgoExplainer';
import {
  buildDashboardUrl,
  changeDashboardUrl,
  CHART_PERIODS,
  DASHBOARD_DEFAULTS,
  DASHBOARD_PATH,
  DASHBOARD_TABS,
  FORECAST_MODELS,
  forecastForInterval,
  INDICATORS,
  intervalForRange,
  MAX_CAPITAL,
  MAX_INDICATORS,
  mergeInitialState,
  normalizeTicker,
  parseCapital,
  parseDashboardUrl,
  selectInsightsView,
  shouldSavePreferences,
} from '../utils/dashboardState';
import { DRAWING_TOOLS, loadDrawings, MAX_DRAWINGS, saveDrawings } from '../utils/drawings';

const formatCurrency = (value, currency = 'USD') => {
  if (value == null) return 'N/A';
  const unit = currency === 'USD' ? '$' : currency ? `${currency} ` : '';
  if (value >= 1_000_000_000) return `${unit}${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${unit}${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${unit}${(value / 1_000).toFixed(2)}K`;
  return `${unit}${value.toFixed(2)}`;
};

const formatPercent = (value) => {
  if (value == null) return 'N/A';
  return `${value.toFixed(2)}%`;
};

const changeColor = (value) => (value == null ? 'text-zinc-400' : value >= 0 ? 'text-emerald-400' : 'text-red-400');

const NO_ROWS = [];

const DEFAULT_WEIGHTS = { sma: 20, rsi: 20, macd: 20, bollinger: 15, stochastic: 15, adx: 10 };
const WEIGHT_LABELS = { sma: 'SMA', rsi: 'RSI', macd: 'MACD', bollinger: 'Bollinger', stochastic: 'Stochastic', adx: 'ADX' };

const INPUT_CLASS = 'w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25';

// Applies on blur or Enter, so typing "25000" does not run five simulations.
function CapitalField({ value, onCommit }) {
  const [draft, setDraft] = useState(null); // null while the field is not being edited
  const commit = () => {
    const amount = parseCapital(draft);
    if (amount != null && amount !== value) onCommit(amount);
    setDraft(null);
  };
  return (
    <label className="block text-xs font-medium text-zinc-400">
      Initial Capital ($)
      <input
        type="number"
        min="1"
        max={MAX_CAPITAL}
        step="any"
        value={draft ?? value}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => { if (event.key === 'Enter') commit(); }}
        className={`mt-1 ${INPUT_CLASS}`}
      />
    </label>
  );
}

// Holds a card's place while a new symbol loads.
function PendingCard({ title, className = '' }) {
  return (
    <div className={`rounded-2xl border border-zinc-800 bg-zinc-900/60 px-5 py-4 ${className}`}>
      <p className="text-sm font-medium text-zinc-300">{title}</p>
      <p className="mt-1 text-xs text-zinc-500">Loading…</p>
    </div>
  );
}

const SIGNAL_STRENGTH = {
  buy_strong: 3,
  buy_medium: 2,
  buy_weak: 1,
  hold: 0,
  sell_weak: -1,
  sell_medium: -2,
  sell_strong: -3,
};

function signalColor(value) {
  if (value >= 3) return '#10b981'; // emerald-500 — strong buy
  if (value >= 2) return '#34d399'; // emerald-400 — medium buy
  if (value >= 1) return '#6ee7b7'; // emerald-300 — weak buy
  if (value <= -3) return '#ef4444'; // red-500 — strong sell
  if (value <= -2) return '#f87171'; // red-400 — medium sell
  return '#fca5a5'; // red-300 — weak sell
}

const TOOL_FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-400';

// Chart toolbar button that stays pressed. The tick means "on" without relying on colour.
function ToggleButton({ pressed, children, ...props }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={`min-h-10 rounded-md px-3 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-8 ${TOOL_FOCUS} ${
        pressed ? 'bg-amber-400 text-zinc-900' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
      }`}
      {...props}
    >
      {pressed ? <span aria-hidden="true">✓ </span> : null}{children}
    </button>
  );
}

export default function Dashboard({ user, session, onSignOut }) {
  const accessToken = session?.access_token;
  const location = useLocation();
  const navigate = useNavigate();
  const {
    preferences,
    loading: prefsLoading,
    loaded: prefsLoaded,
    save: savePreferences,
  } = useUserPreferences(accessToken);

  // Tab, symbol and range live in the address bar. The other settings start from
  // the saved preferences; `settingChanges` holds only what was changed on this page.
  const [settingChanges, setSettingChanges] = useState({});
  const { tab: activeTab, symbol, range, selectedIndicators, forecastModel, initialCapital } = useMemo(
    () => ({
      ...mergeInitialState({ url: parseDashboardUrl(location.search), preferences, defaults: DASHBOARD_DEFAULTS }),
      ...settingChanges,
    }),
    [location.search, preferences, settingChanges],
  );
  const changeSetting = (change) => setSettingChanges((prev) => ({ ...prev, ...change }));
  const chartInterval = intervalForRange(range);
  const primaryIndicator = selectedIndicators[0] ?? 'sma';
  // Until the saved settings have arrived (or failed to), loading a stock would load the wrong one.
  const ready = !prefsLoading;

  // Reads the address at call time: adding to the watchlist, for example, can
  // finish after the user has changed the range or left the page.
  const goTo = useCallback((next) => {
    if (window.location.pathname !== DASHBOARD_PATH) return;
    const target = changeDashboardUrl(window.location.search, next);
    if (target !== `${window.location.pathname}${window.location.search}`) navigate(target);
  }, [navigate]);

  const selectSymbol = useCallback((raw, next = {}) => {
    const ticker = normalizeTicker(raw);
    if (ticker) goTo({ ...next, symbol: ticker });
    return ticker;
  }, [goTo]);

  // Completes or corrects the address without adding a step to the browser history.
  // Not when the saved settings failed to load: after a refresh, the defaults in the
  // address would beat the saved values and then be stored over them.
  useEffect(() => {
    if (!prefsLoaded) return;
    const target = buildDashboardUrl({ tab: activeTab, symbol, range });
    if (target !== `${location.pathname}${location.search}`) navigate(target, { replace: true });
  }, [prefsLoaded, activeTab, symbol, range, location.pathname, location.search, navigate]);

  useEffect(() => {
    if (!shouldSavePreferences({ loaded: prefsLoaded, applied: ready })) return;
    savePreferences({ lastSymbol: symbol, lastRange: range, selectedIndicators, forecastModel, initialCapital });
  }, [prefsLoaded, ready, symbol, range, selectedIndicators, forecastModel, initialCapital, savePreferences]);

  const [symbolInput, setSymbolInput] = useState(symbol);
  const [tickerError, setTickerError] = useState(false);
  const [showForecast, setShowForecast] = useState(true);
  const [showSignals, setShowSignals] = useState(false);
  const [showHeadlines, setShowHeadlines] = useState(true);
  const [chartType, setChartType] = useState('candles');
  const [drawingTool, setDrawingTool] = useState(null); // a value from DRAWING_TOOLS, or null
  const [drawings, setDrawings] = useState(() => ({ symbol, lines: loadDrawings(symbol) }));
  if (drawings.symbol !== symbol) {
    setDrawings({ symbol, lines: loadDrawings(symbol) });
    setDrawingTool(null);
  }
  const changeDrawings = (lines) => {
    saveDrawings(symbol, lines);
    setDrawings({ symbol, lines });
    if (lines.length >= MAX_DRAWINGS) setDrawingTool(null);
  };
  const [compareInput, setCompareInput] = useState('');
  const [compareSymbol, setCompareSymbol] = useState(null);
  const [compareAnswer, setCompareAnswer] = useState(null); // { key, history } or { key, error }
  const [draftWeights, setDraftWeights] = useState(DEFAULT_WEIGHTS);
  const [appliedWeights, setAppliedWeights] = useState(DEFAULT_WEIGHTS);
  const [newsItems, setNewsItems] = useState([]);
  const [accountability, setAccountability] = useState(null);
  const [showDetailedAnalysis, setShowDetailedAnalysis] = useState(false);

  // Opened once, then only hidden, so filters and unsaved text survive a tab switch.
  const [metadataOpened, setMetadataOpened] = useState(false);
  if (activeTab === 'metadata' && !metadataOpened) setMetadataOpened(true);

  // Keep the ticker field in sync when the symbol changes elsewhere (watchlist, back button, saved settings)
  useEffect(() => {
    setSymbolInput(symbol);
    setTickerError(false);
  }, [symbol]);

  // Each answer and each error is filed under the request it belongs to, so the
  // page can tell a current result from one that is about to be replaced.
  const [insightsResult, setInsightsResult] = useState(null);
  const [insightsFailure, setInsightsFailure] = useState(null);
  const [refreshCount, setRefreshCount] = useState(0);
  const insightsRequests = useRef(null);
  if (insightsRequests.current == null) insightsRequests.current = createLatestRequestGate();
  // A renewed token must not reload the page's data, so requests read it when they start.
  const accessTokenRef = useRef(accessToken);
  useEffect(() => {
    accessTokenRef.current = accessToken;
  }, [accessToken]);

  const weights = useMemo(
    () => JSON.stringify(Object.fromEntries(Object.entries(appliedWeights).map(([key, value]) => [key, value / 100]))),
    [appliedWeights],
  );
  const requestKey = JSON.stringify([
    symbol, range, chartInterval, primaryIndicator, forecastModel, initialCapital, weights, refreshCount,
  ]);

  useEffect(() => {
    if (!ready) return undefined;
    const requests = insightsRequests.current;
    const currentRequest = requests.start();
    setInsightsFailure(null);
    const load = async () => {
      try {
        const answer = await getInsights(symbol, {
          range,
          interval: chartInterval,
          indicator: primaryIndicator,
          forecastModel,
          initialCapital,
          weights,
          token: accessTokenRef.current,
          signal: currentRequest.signal,
        });
        if (!currentRequest.isCurrent()) return;
        if (normalizeTicker(answer?.symbol) !== symbol || answer.range !== range || answer.interval !== chartInterval) {
          throw new Error('The returned analytics do not match the selected symbol and period. Please retry.');
        }
        setInsightsResult({ key: requestKey, payload: answer });
        setInsightsFailure(null);
      } catch (err) {
        if (!currentRequest.isCurrent()) return;
        setInsightsFailure({
          key: requestKey,
          message: err instanceof Error ? err.message : 'Unable to load analytics right now.',
        });
      }
    };
    load();
    return () => requests.cancel();
  }, [ready, requestKey, symbol, range, chartInterval, primaryIndicator, forecastModel, initialCapital, weights]);

  const { payload, loading: insightsLoading, dimmed, error: insightsError } = selectInsightsView({
    result: insightsResult,
    failure: insightsFailure,
    requestKey,
    symbol,
  });
  // A new symbol has no numbers yet. The cards stay in place and show "--".
  const waiting = insightsLoading && !payload;
  const dimClass = dimmed ? 'opacity-50 transition-opacity' : 'transition-opacity';

  // Labels next to a number come from the answer it arrived with, not from the
  // controls, which may already be set to something else.
  const stockData = payload?.history ?? NO_ROWS;
  const shownInterval = payload?.interval ?? chartInterval;
  const shownIndicator = payload?.indicator ?? primaryIndicator;
  const shownForecastModel = payload?.forecastModel ?? forecastModel;
  const shownCapital = payload?.simulationSummary?.initialCapital ?? initialCapital;
  const quote = payload?.quote ?? null;
  const research = payload?.research ?? null;
  const momentum = payload?.momentum ?? null;
  const indicatorSnapshots = payload?.indicatorSnapshots ?? null;
  const technicalSummary = payload?.technicalSummary ?? null;
  const conviction = payload?.conviction ?? null;
  const directional = payload?.directional ?? null;
  const priceTargets = payload?.priceTargets ?? null;
  const predictionSeries = payload?.forecast ?? NO_ROWS;
  const simulationSeries = payload?.simulation ?? NO_ROWS;
  const buySignals = payload ? payload.signalSummary?.buy ?? 0 : null;
  const sellSignals = payload ? payload.signalSummary?.sell ?? 0 : null;

  const signalSeries = useMemo(
    () => (payload?.signals ?? [])
      .map((entry, index) => ({ ...entry, date: payload.history?.[index]?.date ?? null }))
      .filter((entry) => entry.signal !== 'hold'),
    [payload],
  );

  const submitTicker = () => {
    const ticker = selectSymbol(symbolInput);
    setTickerError(!ticker);
    if (ticker) setSymbolInput(ticker);
  };

  const analyze = () => {
    if (normalizeTicker(symbolInput) === symbol) setRefreshCount((count) => count + 1);
    else submitTicker();
  };

  useLayoutEffect(() => {
    setAccountability(null);
    setNewsItems([]);
  }, [symbol]);

  useEffect(() => {
    if (!ready) return undefined;
    let cancelled = false;
    const loadAccountability = async () => {
      try {
        const answer = await getAccountability(symbol);
        if (!cancelled) setAccountability(answer ?? null);
      } catch {
        if (!cancelled) setAccountability(null);
      }
    };
    loadAccountability();
    return () => {
      cancelled = true;
    };
  }, [ready, symbol]);

  useEffect(() => {
    if (!ready) return undefined;
    let cancelled = false;
    const loadNews = async () => {
      try {
        const answer = await getNews(symbol);
        if (!cancelled) setNewsItems(answer?.news ?? []);
      } catch (err) {
        if (!cancelled) {
          console.warn('News unavailable', err);
          setNewsItems([]);
        }
      }
    };
    loadNews();
    return () => {
      cancelled = true;
    };
  }, [ready, symbol]);

  // The forecast is daily. Answers without `modelBasis` made it from the bars on the
  // chart, so it is only daily when those are.
  const forecastPoints = useMemo(
    () => (payload?.modelBasis || payload?.interval === '1d'
      ? forecastForInterval(payload.forecast, payload.interval) : NO_ROWS),
    [payload],
  );

  // The compared prices are filed under the symbol and period they belong to, so
  // the chart never lines them up with bars of another period.
  const compareKey = (period, interval) => `${compareSymbol} ${period} ${interval}`;
  const compareWanted = compareSymbol && compareSymbol !== symbol ? compareKey(range, chartInterval) : null;
  useEffect(() => {
    if (!ready || !compareWanted) return undefined;
    let cancelled = false;
    getHistory(compareSymbol, { range, interval: chartInterval })
      .then((answer) => { if (!cancelled) setCompareAnswer({ key: compareWanted, history: answer?.history ?? [] }); })
      .catch((error) => { if (!cancelled) setCompareAnswer({ key: compareWanted, error: error.message }); });
    return () => {
      cancelled = true;
    };
  }, [ready, compareWanted, compareSymbol, range, chartInterval]);
  const compareReady = compareWanted && payload && compareAnswer?.history
    && compareAnswer.key === compareKey(payload.range, payload.interval);
  const compare = useMemo(
    () => (compareReady ? { symbol: compareSymbol, history: compareAnswer.history } : null),
    [compareReady, compareSymbol, compareAnswer],
  );
  const compareMessage = !compareSymbol ? ''
    : compareSymbol === symbol ? `${symbol} is already on the chart.`
      : compareAnswer?.key !== compareWanted ? `Loading ${compareSymbol}…`
        : compareAnswer.error ?? '';

  const submitCompare = (event) => {
    event.preventDefault();
    const ticker = normalizeTicker(compareInput);
    if (ticker) setCompareSymbol(ticker);
  };

  const simulationChart = useMemo(
    () =>
      simulationSeries.map((row) => ({
        date: row.date,
        value: row.value,
      })),
    [simulationSeries],
  );

  const finalPortfolioValue = payload?.simulationSummary?.finalValue ?? simulationChart.at(-1)?.value ?? null;
  const totalReturn = payload?.simulationSummary?.totalReturn ?? (finalPortfolioValue != null
    ? ((finalPortfolioValue - shownCapital) / shownCapital) * 100
    : null);

  const indicatorSnapshotDisplay = useMemo(() => {
    const snapshot = indicatorSnapshots?.[shownIndicator];
    if (snapshot == null) return '--';
    if (typeof snapshot === 'number') return snapshot.toFixed(2);
    if (typeof snapshot === 'object') {
      if (shownIndicator === 'bollinger') {
        return snapshot.middle != null ? `$${snapshot.middle.toFixed(2)}` : '--';
      }
      if (shownIndicator === 'macd') {
        if (snapshot.divergence != null) {
          return `Δ ${snapshot.divergence.toFixed(2)}`;
        }
        if (snapshot.macd != null && snapshot.signal != null) {
          return `${snapshot.macd.toFixed(2)} | ${snapshot.signal.toFixed(2)}`;
        }
      }
      if (shownIndicator === 'stochastic') {
        if (snapshot.percentK != null && snapshot.percentD != null) {
          return `K ${snapshot.percentK.toFixed(1)} / D ${snapshot.percentD.toFixed(1)}`;
        }
      }
      if (shownIndicator === 'adx') {
        if (snapshot.adx != null) {
          const plus = snapshot.plusDI != null ? snapshot.plusDI.toFixed(1) : '--';
          const minus = snapshot.minusDI != null ? snapshot.minusDI.toFixed(1) : '--';
          return `${snapshot.adx.toFixed(2)} ( +DI ${plus} / −DI ${minus} )`;
        }
      }
    }
    return String(snapshot);
  }, [indicatorSnapshots, shownIndicator]);

  const Tip = ({ text }) => (
    <span className="group relative ml-1 inline-flex cursor-help items-center">
      <span className="rounded-full border border-zinc-600 px-1 text-[10px] text-zinc-500 group-hover:border-zinc-400 group-hover:text-zinc-300">?</span>
      <span className="pointer-events-none absolute left-1/2 top-full z-50 mt-1 w-56 -translate-x-1/2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-200 opacity-0 shadow-xl transition-opacity group-hover:opacity-100">
        {text}
      </span>
    </span>
  );

  return (
    <div className="min-h-screen bg-zinc-950 pb-16">
      <header className="sticky top-0 z-20 border-b border-zinc-800 bg-zinc-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-zinc-100">Patterngrow</h1>
            <p className="text-xs text-zinc-500">
              Stock intelligence &amp; portfolio analytics
            </p>
          </div>
          <div className="flex items-center gap-3">
            {user?.user_metadata?.avatar_url ? (
              <img
                src={user.user_metadata.avatar_url}
                alt={user.user_metadata.full_name ?? user.email}
                className="h-10 w-10 rounded-full border border-zinc-700 object-cover"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div
                aria-label={user?.email ?? 'User avatar'}
                className="flex h-10 w-10 items-center justify-center rounded-full border border-zinc-700 bg-zinc-800 text-sm font-semibold text-white"
              >
                {user?.email?.slice(0, 2)?.toUpperCase() ?? 'U'}
              </div>
            )}
            <div className="text-right">
              <p className="text-sm font-medium text-white">
                {user?.user_metadata?.full_name ?? user?.email ?? 'Signed In'}
              </p>
              <p className="text-xs text-zinc-500">Signed in</p>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-300 transition hover:border-red-400 hover:text-red-300"
            >
              Sign out
            </button>
          </div>
        </div>
        <div className="border-t border-zinc-800 bg-zinc-900/60">
          <div className="mx-auto flex max-w-7xl items-center gap-3 overflow-x-auto px-6 py-2">
            <Link to="/research" className="shrink-0 rounded-full border border-amber-400/30 px-4 py-1.5 text-xs font-semibold text-amber-200">Research workspace ↗</Link>
            {DASHBOARD_TABS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => goTo({ tab: tab.id })}
                  className={`rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                    active ? 'bg-amber-400/25 text-amber-100 ring-1 ring-amber-400/40' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <main className="mx-auto mt-10 max-w-7xl px-6">
        {!ready ? <p role="status" className="text-sm text-zinc-400">Loading your settings…</p> : null}

        {ready && activeTab === 'overview' ? (
          <div className="flex flex-col gap-6 lg:flex-row">
            <aside className="flex w-full flex-col gap-6 lg:w-80">
          <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 shadow-inner">
            <h2 className="text-lg font-semibold text-white">Symbol</h2>
            <form className="mt-4" onSubmit={(event) => { event.preventDefault(); submitTicker(); }}>
              <label htmlFor="dashboard-ticker" className="text-xs font-medium text-zinc-400">Ticker</label>
              <div className="mt-1 flex gap-2">
                <input
                  id="dashboard-ticker"
                  value={symbolInput}
                  onChange={(event) => { setSymbolInput(event.target.value.toUpperCase()); setTickerError(false); }}
                  placeholder="e.g. AAPL"
                  autoComplete="off"
                  aria-invalid={tickerError}
                  aria-describedby={tickerError ? 'dashboard-ticker-error' : undefined}
                  className={`min-w-0 ${INPUT_CLASS}`}
                />
                <button
                  type="submit"
                  className="min-h-10 shrink-0 rounded-lg border border-zinc-700 px-3 text-sm font-semibold text-zinc-200 transition hover:border-amber-400 hover:text-amber-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-400"
                >
                  Load
                </button>
              </div>
              {tickerError ? (
                <p id="dashboard-ticker-error" role="alert" className="mt-2 text-xs text-amber-200">
                  Enter a ticker such as AAPL or BRK.B.
                </p>
              ) : null}
            </form>
          </section>

          <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 shadow-inner">
            <h2 className="text-lg font-semibold text-white">Technical Indicators</h2>
            <p className="mb-4 text-xs text-zinc-400">Select up to 4 indicators to overlay and evaluate.</p>
            <div className="space-y-2">
              {INDICATORS.map((indicator) => {
                const active = selectedIndicators.includes(indicator.value);
                return (
                  <label
                    key={indicator.value}
                    className={`flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2 text-sm ${
                      active ? 'border-amber-400/50 bg-amber-400/10 text-zinc-100' : 'border-zinc-700 bg-zinc-950 text-zinc-300'
                    }`}
                  >
                    <span>{indicator.label}</span>
                    <input
                      type="checkbox"
                      checked={active}
                      disabled={!active && selectedIndicators.length >= MAX_INDICATORS}
                      onChange={(event) => {
                        const { checked } = event.target;
                        if (checked && selectedIndicators.length >= MAX_INDICATORS) return; // already at cap
                        changeSetting({
                          selectedIndicators: checked
                            ? [...new Set([...selectedIndicators, indicator.value])]
                            : selectedIndicators.filter((item) => item !== indicator.value),
                        });
                      }}
                      className="h-4 w-4 accent-amber-400 disabled:cursor-not-allowed disabled:opacity-40"
                    />
                  </label>
                );
              })}
            </div>
          </section>

          <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 shadow-inner">
            <h2 className="text-lg font-semibold text-white">Forecast & Simulation</h2>
            <div className="mt-4 space-y-4">
              <div>
                <label className="text-xs font-medium text-zinc-400">Forecast Model</label>
                <select
                  value={forecastModel}
                  onChange={(event) => changeSetting({ forecastModel: event.target.value })}
                  className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25"
                >
                  {FORECAST_MODELS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                {(() => {
                  const selected = FORECAST_MODELS.find((m) => m.value === forecastModel);
                  return selected?.description ? (
                    <p className="mt-1 text-xs text-zinc-500">{selected.description}</p>
                  ) : null;
                })()}
              </div>
              <CapitalField value={initialCapital} onCommit={(amount) => changeSetting({ initialCapital: amount })} />
              <button
                type="button"
                onClick={analyze}
                disabled={insightsLoading}
                className="w-full rounded-lg bg-amber-400 px-3 py-2 text-sm font-semibold text-zinc-900 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {insightsLoading ? 'Analyzing…' : 'Analyze'}
              </button>
            </div>
          </section>

            <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 shadow-inner">
              <h2 className="text-lg font-semibold text-white">Indicator Weights</h2>
              <p className="mb-3 text-xs text-zinc-400">
                How much each indicator counts in the signal score and the weighted vote. They are scaled to add up to 100%.
              </p>
              <div className="space-y-2">
                {Object.keys(DEFAULT_WEIGHTS).map((key) => (
                  <label key={key} className="block text-xs text-zinc-400">
                    {WEIGHT_LABELS[key]} ({draftWeights[key]})
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="5"
                      value={draftWeights[key]}
                      onChange={(event) =>
                        setDraftWeights((prev) => ({ ...prev, [key]: Number(event.target.value) }))
                      }
                      className="mt-1 w-full accent-amber-400"
                    />
                  </label>
                ))}
              </div>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => setAppliedWeights(draftWeights)}
                  className="flex-1 rounded-lg bg-amber-400 px-3 py-2 text-sm font-semibold text-zinc-900 transition hover:bg-amber-300"
                >
                  Apply Weights
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDraftWeights(DEFAULT_WEIGHTS);
                    setAppliedWeights(DEFAULT_WEIGHTS);
                  }}
                  className="rounded-lg border border-zinc-700 px-3 py-2 text-sm font-semibold text-zinc-300 transition hover:border-amber-400 hover:text-amber-200"
                >
                  Reset
                </button>
              </div>
            </section>

            <WatchlistTable
              user={session?.user ?? user}
              accessToken={accessToken}
              activeSymbol={symbol}
              onSelectSymbol={(ticker) => selectSymbol(ticker)}
            />
          </aside>

          <section className="flex-1 space-y-6">
          {insightsError ? (
            <div role="alert" className="rounded-2xl border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-200">
              {insightsError}{payload ? ' The dimmed figures are from the last successful load.' : ''}
            </div>
          ) : null}

          {waiting ? <PendingCard title="Volume &amp; historical risk" className="min-h-[330px]" /> : (
            <div className={dimClass}>
              <MarketResearchPanel research={research} interval={shownInterval} compactView />
            </div>
          )}

          <AlgoExplainer />

          <div aria-busy={insightsLoading} className={`space-y-6 ${dimClass}`}>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
              <p className="text-xs font-medium text-zinc-500">Last Price · {symbol}</p>
              <p className="mt-1 text-2xl font-semibold text-white">
                {quote?.regularMarketPrice != null ? formatCurrency(quote.regularMarketPrice, quote.currency ?? null) : '--'}
              </p>
              <p
                className={`text-xs ${changeColor(quote?.regularMarketChangePercent)}`}
              >
                {quote?.regularMarketChangePercent != null
                  ? formatPercent(quote.regularMarketChangePercent)
                  : 'N/A'}
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
              <p className="text-xs font-medium text-zinc-500">Market Cap</p>
              <p className="mt-1 text-2xl font-semibold text-white">
                {quote?.marketCap ? formatCurrency(quote.marketCap, quote.currency ?? null) : '--'}
              </p>
              <p className="text-xs text-zinc-400">Avg Volume: {quote?.averageDailyVolume10Day?.toLocaleString() ?? 'N/A'}</p>
            </div>
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
              <p className="text-xs font-medium text-zinc-500">Latest Bar Change</p>
              <p className="mt-1 text-2xl font-semibold text-white">
                {momentum?.change != null ? formatCurrency(momentum.change, research?.metadata?.currency ?? null) : '--'}
              </p>
              <p
                className={`text-xs ${changeColor(momentum?.changePercent)}`}
              >
                {momentum?.changePercent != null ? formatPercent(momentum.changePercent) : 'N/A'}
              </p>
            </div>
          </div>

          {indicatorSnapshots || waiting ? (
            <RegimePanel indicatorSnapshots={indicatorSnapshots} stockData={stockData} />
          ) : null}

          {technicalSummary || waiting ? (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6">
              <h3 className="text-lg font-semibold text-white">Technical Snapshot</h3>
              <p className="mt-2 text-sm text-zinc-300">{technicalSummary ?? 'Loading…'}</p>
            </div>
          ) : null}

          {conviction || waiting ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
                <p className="text-xs text-zinc-500">Signal score<Tip text="A weighted vote across 6 indicators (SMA, RSI, MACD, Bollinger, Stochastic, ADX), from −1 to +1. It describes past prices and is not a probability." /></p>
                <p className={`mt-1 text-2xl font-semibold ${conviction == null ? 'text-white' : conviction.score >= 0 ? 'text-emerald-300' : 'text-red-300'}`}>
                  {conviction?.label ?? '--'}
                </p>
                <p className="text-xs text-zinc-400">
                  {conviction ? `Score ${conviction.score >= 0 ? '+' : ''}${conviction.score}` : 'Loading…'}
                </p>
              </div>
              <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
                <p className="text-xs text-zinc-500">5-Day Direction<Tip text="A logistic regression classifier trained on recent indicator snapshots. Predicts whether price is more likely up or down in the next 5 trading days." /></p>
                <p className="mt-1 text-2xl font-semibold text-white">
                  {directional?.probUp != null ? `${(directional.probUp * 100).toFixed(0)}% up` : '--'}
                </p>
                <p className="text-xs text-zinc-400">
                  {directional
                    ? `Holdout accuracy ${(directional.accuracy * 100).toFixed(0)}% on ${directional.testSamples} samples — random baseline is 50%`
                    : waiting ? 'Loading…' : 'Insufficient history for the classifier.'}
                </p>
              </div>
            </div>
          ) : null}

          {waiting ? <PendingCard title="Explain this state" /> : null}
          {payload ? <RatingAuditPanel key={symbol} snapshot={payload} token={accessToken} /> : null}
          </div>

          <FundamentalsCard symbol={symbol} />
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6">
            <div className="mb-4 space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-lg font-semibold text-white">Price Action</h3>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    {{ yahoo: 'Yahoo Finance', twelvedata: 'Twelve Data', google: 'Google Finance', synthetic: 'Synthetic sample', unavailable: 'Data unavailable', loading: 'Loading' }[payload?.dataSource ?? (waiting ? 'loading' : 'unavailable')] ?? 'Unknown source'} · Feed delay unverified
                  </p>
                </div>
                <span role="status" className="text-xs text-amber-300">
                  {insightsLoading ? (dimmed ? 'Updating…' : 'Loading…') : ''}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div role="group" aria-label="Period" className="flex flex-wrap gap-1">
                  {CHART_PERIODS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      aria-pressed={range === p.range}
                      onClick={() => goTo({ range: p.range })}
                      className={`min-h-10 min-w-10 rounded-md px-2.5 text-xs font-semibold transition sm:min-h-8 ${TOOL_FOCUS} ${
                        range === p.range
                          ? 'bg-amber-400 text-zinc-900'
                          : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <div role="group" aria-label="Chart type" className="flex gap-1">
                  <ToggleButton pressed={chartType === 'candles'} onClick={() => setChartType('candles')}>Candles</ToggleButton>
                  <ToggleButton pressed={chartType === 'line'} onClick={() => setChartType('line')}>Line</ToggleButton>
                </div>
                <div role="group" aria-label="Show on the chart" className="flex flex-wrap gap-1">
                  <ToggleButton pressed={showForecast} onClick={() => setShowForecast((v) => !v)}>Forecast</ToggleButton>
                  <ToggleButton pressed={showSignals} onClick={() => setShowSignals((v) => !v)}>Signals</ToggleButton>
                  <ToggleButton pressed={showHeadlines} onClick={() => setShowHeadlines((v) => !v)}>Headlines</ToggleButton>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div role="group" aria-label="Draw a line" className="flex flex-wrap items-center gap-1">
                  <span className="mr-1 text-xs text-zinc-400">Draw</span>
                  {DRAWING_TOOLS.map(({ value, label }) => (
                    <ToggleButton
                      key={value}
                      pressed={drawingTool === value}
                      disabled={!stockData.length || drawings.lines.length >= MAX_DRAWINGS}
                      onClick={() => setDrawingTool((current) => (current === value ? null : value))}
                    >
                      {label}
                    </ToggleButton>
                  ))}
                </div>
                <form onSubmit={submitCompare} className="flex flex-wrap items-center gap-1">
                  <label htmlFor="chart-compare" className="mr-1 text-xs text-zinc-400">Compare with</label>
                  <input
                    id="chart-compare"
                    value={compareInput}
                    onChange={(event) => setCompareInput(event.target.value.toUpperCase())}
                    placeholder="e.g. SPY"
                    autoComplete="off"
                    className={`min-h-10 w-24 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-xs text-zinc-100 sm:min-h-8 ${TOOL_FOCUS}`}
                  />
                  <button
                    type="submit"
                    disabled={!normalizeTicker(compareInput)}
                    className={`min-h-10 rounded-md bg-zinc-800 px-3 text-xs font-semibold text-zinc-300 transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-8 ${TOOL_FOCUS}`}
                  >
                    Compare
                  </button>
                  {compareSymbol ? (
                    <button
                      type="button"
                      onClick={() => { setCompareSymbol(null); setCompareInput(''); }}
                      className={`min-h-10 rounded-md bg-zinc-800 px-3 text-xs font-semibold text-zinc-300 transition hover:bg-zinc-700 sm:min-h-8 ${TOOL_FOCUS}`}
                    >
                      Remove {compareSymbol}
                    </button>
                  ) : null}
                </form>
              </div>
              <p role="status" className="min-h-4 text-xs text-zinc-400">
                {[
                  drawings.lines.length >= MAX_DRAWINGS ? `This chart has ${MAX_DRAWINGS} lines, the most it can hold. Delete one to draw another.`
                    : drawingTool === 'horizontal' ? 'Click the chart to place the line.'
                      : drawingTool ? 'Click the chart twice, once for each end of the line.' : '',
                  compareMessage,
                ].filter(Boolean).join(' ')}
              </p>
            </div>
            {stockData.length > 0 || insightsLoading ? (
              <div className="relative">
                <PriceChart
                  symbol={symbol}
                  history={stockData}
                  interval={shownInterval}
                  indicators={selectedIndicators}
                  forecast={showForecast ? forecastPoints : NO_ROWS}
                  signals={showSignals ? payload?.signals : NO_ROWS}
                  news={showHeadlines ? newsItems : NO_ROWS}
                  compare={compare}
                  chartType={chartType}
                  drawings={drawings.lines}
                  onDrawingsChange={changeDrawings}
                  tool={drawingTool}
                  dimmed={dimmed}
                />
                {stockData.length === 0 ? (
                  <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-zinc-400">Loading price data…</p>
                ) : null}
                {showForecast && predictionSeries.length > 0 && forecastPoints.length === 0 ? (
                  <p className="mt-2 text-xs text-zinc-400">The forecast is made from daily prices, so it is not drawn on this chart.</p>
                ) : null}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-zinc-700 bg-zinc-950/40 p-6 text-sm text-zinc-500">
                {insightsError ? 'Could not load price data — check the ticker symbol or try again.' : 'No price history available for the current configuration.'}
              </div>
            )}
          </div>

          <div aria-busy={insightsLoading} className={`space-y-6 ${dimClass}`}>
          {payload || waiting ? (
            <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
              <h3 className="text-sm font-semibold text-zinc-200">Buy and Sell Signals</h3>
              <p className="mt-1 text-xs text-zinc-500">
                {shownIndicator.toUpperCase()} signals — strength from −3 (strong sell) to +3 (strong buy)
              </p>
              <div className="mt-4 grid grid-cols-4 gap-3">
                <div>
                  <p className="text-xs font-medium text-zinc-500">Total</p>
                  <p className="mt-1 text-lg font-semibold text-zinc-100">{payload ? buySignals + sellSignals : '--'}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-zinc-500">Buy</p>
                  <p className="mt-1 text-lg font-semibold text-emerald-400">{buySignals ?? '--'}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-zinc-500">Sell</p>
                  <p className="mt-1 text-lg font-semibold text-red-400">{sellSignals ?? '--'}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-zinc-500">Snapshot</p>
                  <p className="mt-1 text-sm text-zinc-200">{indicatorSnapshotDisplay}</p>
                </div>
              </div>
              {waiting ? (
                <div className="mt-4 h-32" />
              ) : signalSeries.length > 0 ? (
                <div className="mt-4 h-32">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={signalSeries.map((s) => ({
                        date: s.date ? new Date(s.date).toLocaleDateString() : '',
                        strength: SIGNAL_STRENGTH[s.signal] ?? 0,
                      }))}
                      margin={{ top: 4, right: 0, left: -24, bottom: 0 }}
                    >
                      <CartesianGrid stroke="#27272a" strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="date"
                        tick={{ fontSize: 9, fill: '#71717a' }}
                        minTickGap={30}
                      />
                      <YAxis
                        domain={[-3, 3]}
                        ticks={[-3, -2, -1, 0, 1, 2, 3]}
                        tick={{ fontSize: 9, fill: '#71717a' }}
                      />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#18181b', borderColor: '#3f3f46', borderRadius: '0.5rem', fontSize: 11 }}
                        formatter={(value) => [value > 0 ? `Buy +${value}` : `Sell ${value}`, 'Strength']}
                      />
                      <Bar dataKey="strength" radius={[2, 2, 0, 0]}>
                        {signalSeries.map((s, index) => (
                          <Cell key={index} fill={signalColor(SIGNAL_STRENGTH[s.signal] ?? 0)} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="mt-3 text-xs text-zinc-500">No non-hold signals in this period.</p>
              )}
            </section>
          ) : null}

          {simulationSeries.length > 0 || waiting ? (
            <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6">
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-semibold text-white">Portfolio Simulation</h3>
                  <p className="mt-1 text-xs text-zinc-400">
                    Simulated using {shownIndicator.toUpperCase()} signals on ${shownCapital.toLocaleString()} starting capital.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div>
                  <p className="text-xs font-medium text-zinc-500">Initial Capital</p>
                  <p className="mt-1 text-lg font-semibold text-white">{formatCurrency(shownCapital)}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-zinc-500">Final Value</p>
                  <p className="mt-1 text-lg font-semibold text-white">
                    {finalPortfolioValue != null ? formatCurrency(finalPortfolioValue) : '--'}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium text-zinc-500">Return</p>
                  <p
                    className={`mt-1 text-lg font-semibold ${changeColor(totalReturn)}`}
                  >
                    {totalReturn != null ? formatPercent(totalReturn) : '--'}
                  </p>
                </div>
              </div>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={simulationChart}>
                    <CartesianGrid stroke="#27272a" strokeDasharray="3 3" />
                    <XAxis dataKey="date" tickFormatter={(value) => new Date(value).toLocaleDateString()} />
                    <YAxis tickFormatter={(value) => `$${(value / 1000).toFixed(1)}k`} />
                    <Tooltip
                      formatter={(value) => formatCurrency(value)}
                      contentStyle={{ backgroundColor: '#18181b', borderColor: '#27272a', borderRadius: '0.75rem' }}
                      labelFormatter={(value) => `Date: ${new Date(value).toLocaleDateString()}`}
                    />
                    <Line type="monotone" dataKey="value" stroke="#22d3ee" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </section>
          ) : null}

          {predictionSeries.length > 0 || waiting ? (
            <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6">
              <h3 className="text-lg font-semibold text-white">Forecast Highlights</h3>
              <p className="mt-2 text-sm text-zinc-400">
                Forecasts extend 60 days ahead. Bands are an 80% confidence interval derived from historical volatility — wider bands mean less certainty, not a promise of range.
              </p>
              <div className="mt-4 grid grid-cols-2 gap-4 text-sm text-zinc-300 md:grid-cols-4">
                <div>
                  <p className="text-xs font-medium text-zinc-500">Model</p>
                  <p className="mt-1 font-semibold text-white">{shownForecastModel.toUpperCase()}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-zinc-500">Base</p>
                  <p className="mt-1 text-white">
                    {priceTargets?.base ? `$${priceTargets.base.toFixed(2)}` : waiting ? '--' : 'N/A'}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium text-zinc-500">Upper band (80%)</p>
                  <p className="mt-1 text-white">
                    {priceTargets?.optimistic ? `$${priceTargets.optimistic.toFixed(2)}` : waiting ? '--' : 'N/A'}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium text-zinc-500">Lower band (80%)</p>
                  <p className="mt-1 text-white">
                    {priceTargets?.conservative ? `$${priceTargets.conservative.toFixed(2)}` : waiting ? '--' : 'N/A'}
                  </p>
                </div>
              </div>
            </section>
          ) : null}
          </div>

          <div>
            <button
              type="button"
              onClick={() => setShowDetailedAnalysis((prev) => !prev)}
              className="flex items-center gap-2 text-xs font-medium text-zinc-400 transition hover:text-zinc-200"
            >
              <span className="inline-block w-3">{showDetailedAnalysis ? '▲' : '▼'}</span>
              {showDetailedAnalysis ? 'Hide' : 'Show'} forecast accountability &amp; news
            </button>
          </div>
          {showDetailedAnalysis ? (
          <>
          {accountability?.rows?.length ? (
            <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6">
              <h3 className="text-lg font-semibold text-white">Forecast Accountability</h3>
              <p className="mt-1 text-xs text-zinc-400">
                What the models said on past days vs. what actually happened.
                {accountability.summary?.bandHitRate != null
                  ? ` Band hit rate ${(accountability.summary.bandHitRate * 100).toFixed(0)}% · direction ${accountability.summary.directionHitRate != null ? (accountability.summary.directionHitRate * 100).toFixed(0) + '%' : '—'} over ${accountability.summary.graded} graded forecasts. (50% = random baseline)`
                  : ''}
              </p>
              <div className="mt-4 overflow-x-auto rounded-xl border border-zinc-800">
                <table className="min-w-full divide-y divide-zinc-800 text-sm text-zinc-200">
                  <thead className="bg-zinc-900/60 text-xs uppercase tracking-wide text-zinc-400">
                    <tr>
                      <th className="px-4 py-2 text-left">Forecast date</th>
                      <th className="px-4 py-2 text-left">Model</th>
                      <th className="px-4 py-2 text-right">Predicted</th>
                      <th className="px-4 py-2 text-right">Band</th>
                      <th className="px-4 py-2 text-right">Actual</th>
                      <th className="px-4 py-2 text-center">In band<Tip text="Whether the actual price fell within the model's 80% confidence interval on the target date." /></th>
                      <th className="px-4 py-2 text-center">Direction</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800">
                    {accountability.rows.slice(0, 10).map((row) => (
                      <tr key={`${row.snapshotDate}-${row.model}`}>
                        <td className="px-4 py-2 text-zinc-300">{row.snapshotDate}</td>
                        <td className="px-4 py-2 text-zinc-300">{row.model}</td>
                        <td className="px-4 py-2 text-right">{row.base != null ? `$${row.base.toFixed(2)}` : '—'}</td>
                        <td className="px-4 py-2 text-right text-zinc-400">
                          {row.lower != null ? `${row.lower.toFixed(2)}–${row.upper.toFixed(2)}` : '—'}
                        </td>
                        <td className="px-4 py-2 text-right font-semibold text-white">{row.actual != null ? `$${row.actual.toFixed(2)}` : '—'}</td>
                        <td className={`px-4 py-2 text-center ${row.inBand ? 'text-emerald-300' : 'text-red-300'}`}>
                          {row.inBand == null ? '—' : row.inBand ? 'Yes' : 'No'}
                        </td>
                        <td className={`px-4 py-2 text-center ${row.directionHit ? 'text-emerald-300' : 'text-red-300'}`}>
                          {row.directionHit == null ? '—' : row.directionHit ? 'Hit' : 'Miss'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6">
            <h3 className="text-lg font-semibold text-white">Market Narrative</h3>
            {newsItems.length === 0 ? (
              <p className="mt-2 text-sm text-zinc-500">
                No recent news available for {symbol}.
              </p>
            ) : (
              <ul className="mt-4 space-y-3 text-sm text-zinc-300">
                {newsItems.map((item) => (
                  <li key={item.url} className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
                    <a href={item.url} target="_blank" rel="noreferrer" className="font-semibold text-zinc-100 transition-colors hover:text-amber-300">
                      {item.title}
                    </a>
                    <p className="mt-1 text-xs text-zinc-400">{item.summary}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
          </>
          ) : null}
          </section>
        </div>
        ) : null}

        {ready && metadataOpened ? (
          <div hidden={activeTab !== 'metadata'}>
            <MetadataExplorer
              symbol={symbol}
              symbolMetadata={payload?.metadata ?? null}
              accessToken={accessToken}
              onSelectSymbol={selectSymbol}
            />
          </div>
        ) : null}

        {ready && activeTab === 'watchlist' ? (
          <div className="max-w-md">
            <WatchlistTable
              user={session?.user ?? user}
              accessToken={accessToken}
              activeSymbol={symbol}
              onSelectSymbol={(ticker) => selectSymbol(ticker, { tab: 'overview' })}
            />
          </div>
        ) : null}

        {ready && activeTab === 'advanced' ? <AdvancedBacktest symbol={symbol} accessToken={accessToken} /> : null}

        {ready && activeTab === 'alerts' ? <AlertsPanel accessToken={accessToken} defaultSymbol={symbol} /> : null}

        {ready && activeTab === 'portfolio' ? <PortfolioPanel accessToken={accessToken} /> : null}
        {ready && activeTab === 'trading' ? <BrokerPanel accessToken={accessToken} defaultSymbol={symbol} /> : null}

        {ready && activeTab === 'assistant' ? <MiniAssistant accessToken={accessToken} symbol={symbol} /> : null}
      </main>

      <footer className="mx-auto mt-10 max-w-7xl px-6 text-xs text-zinc-500">
        <p>Prices delayed 15 min. Not financial advice.</p>
      </footer>
    </div>
  );
}