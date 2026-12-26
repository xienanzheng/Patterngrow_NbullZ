import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import AdvancedBacktest from './AdvancedBacktest';
import AlertsPanel from './AlertsPanel';
import BrokerPanel from './BrokerPanel';
import { FoldedCard } from './Card';
import ForecastCard from './ForecastCard';
import FundamentalsCard from './FundamentalsCard';
import MarketResearchPanel from './MarketResearchPanel';
import MetadataExplorer from './MetadataExplorer';
import MiniAssistant from './MiniAssistant';
import NewsPanel from './NewsPanel';
import NotFound from './NotFound';
import PortfolioPanel from './PortfolioPanel';
import PriceChart from './PriceChart';
import RatingAuditPanel from './RatingAuditPanel';
import RegimePanel from './RegimePanel';
import ScoreCard from './ScoreCard';
import SettingsDrawer from './SettingsDrawer';
import SimulationPanel from './SimulationPanel';
import SymbolSearch from './SymbolSearch';
import TrackRecordPanel from './TrackRecordPanel';
import WatchlistTable from './WatchlistTable';
import { useUserPreferences } from '../hooks/useUserPreferences';
import { createLatestRequestGate, getAccountability, getHistory, getInsights, getNews } from '../services/api';
import { companyName, modelDay, pricesFrom, simulationView, strategyOf, trackRecord } from '../utils/analysisText';
import { isIntraday } from '../utils/chartData';
import {
  buildDashboardUrl,
  changeDashboardUrl,
  CHART_PERIODS,
  DASHBOARD_DEFAULTS,
  DASHBOARD_PATH,
  DASHBOARD_TABS,
  DEFAULT_WEIGHTS,
  forecastForInterval,
  intervalForRange,
  lastLoadedSymbol,
  loadProblem,
  loadStrategy,
  mergeInitialState,
  normalizeTicker,
  parseDashboardUrl,
  saveStrategy,
  selectCompareView,
  selectInsightsView,
  shouldSavePreferences,
} from '../utils/dashboardState';
import { DRAWING_TOOLS, loadDrawings, MAX_DRAWINGS, saveDrawings } from '../utils/drawings';
import { formatChange, formatPrice, formatSigned, priceDecimals } from '../utils/format';
import { newsView } from '../utils/news';
import { addRecent, loadRecents, saveRecents } from '../utils/symbolSearch';
import { BUTTON, directionColor, FOCUS, PANEL } from '../utils/ui';

const NO_ROWS = [];

// Chart toolbar button that stays pressed. The tick says "on" without relying on colour; the choices of one do without.
function ToggleButton({ pressed, tick = true, children, ...props }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={`min-h-10 min-w-10 rounded-md px-2.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-8 ${FOCUS} ${
        pressed ? 'bg-amber-400/15 text-amber-200' : 'text-zinc-300 hover:bg-zinc-800'
      }`}
      {...props}
    >
      {pressed && tick ? <span aria-hidden="true">✓ </span> : null}{children}
    </button>
  );
}

/** Symbol, company, price and its change since the previous close. `headingRef` can take the focus. */
function PriceHeading({ symbol, name, quote, currency, loading, headingRef, className = '' }) {
  const price = quote?.regularMarketPrice ?? null;
  const previous = quote?.regularMarketPreviousClose ?? null;
  const change = price != null && previous != null ? price - previous : null;
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
      <h1 ref={headingRef} tabIndex={-1} className={`min-w-0 text-xl font-semibold text-zinc-50 ${FOCUS}`}>
        {symbol}{name ? <span className="ml-1 text-base font-normal text-zinc-300"> {name}</span> : null}
      </h1>
      <p className={`flex flex-wrap items-baseline gap-x-2 ${className}`}>
        <span className="text-2xl font-semibold text-zinc-50">{formatPrice(price, currency)}</span>
        {change != null ? (
          <>
            <span className={`text-sm font-medium ${directionColor(change)}`}>
              {formatSigned(change, priceDecimals(price))} ({formatChange((change / previous) * 100)})
            </span>
            <span className="text-xs text-zinc-400">since the previous close</span>
          </>
        ) : <span className="text-sm text-zinc-400">{loading ? 'Loading…' : price != null ? 'Change not available' : 'Price not available'}</span>}
      </p>
    </div>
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
  const chartInterval = intervalForRange(range);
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

  // The company name the reader just chose. The prices often arrive without one.
  const [picked, setPicked] = useState(null); // { symbol, name }

  // The search and the watchlist can be used far down the page, where a new stock would not show.
  const showSymbol = (raw, name = null, next = { tab: 'overview' }) => {
    const ticker = selectSymbol(raw, next);
    if (!ticker) return;
    if (name) setPicked({ symbol: ticker, name });
    window.scrollTo({ top: 0 });
  };

  // Completes or corrects the address without adding a step to the browser history.
  // Not when the saved settings failed to load: after a refresh, the defaults in the
  // address would beat the saved values and then be stored over them.
  useEffect(() => {
    if (!prefsLoaded) return;
    const target = buildDashboardUrl({ tab: activeTab, symbol, range });
    if (target !== `${location.pathname}${location.search}`) navigate(target, { replace: true });
  }, [prefsLoaded, activeTab, symbol, range, location.pathname, location.search, navigate]);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false); // on phones; wider screens always show the tools
  // What the simulated trading follows. The indicators on the chart do not change it.
  const [strategy, setStrategy] = useState(loadStrategy);
  const changeSettings = ({ strategy: nextStrategy, ...change }) => {
    if (nextStrategy) {
      saveStrategy(nextStrategy);
      setStrategy(nextStrategy);
    }
    if (Object.keys(change).length) setSettingChanges((prev) => ({ ...prev, ...change }));
  };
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
  const [compareCount, setCompareCount] = useState(0); // presses of Compare
  const [compareAnswer, setCompareAnswer] = useState(null); // see selectCompareView
  const [appliedWeights, setAppliedWeights] = useState(DEFAULT_WEIGHTS);

  // Opened once, then only hidden, so filters and unsaved text survive a tab switch.
  const [metadataOpened, setMetadataOpened] = useState(false);
  if (activeTab === 'metadata' && !metadataOpened) setMetadataOpened(true);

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
    symbol, range, chartInterval, strategy, forecastModel, initialCapital, weights, refreshCount,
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
          indicator: strategy,
          forecastModel,
          initialCapital,
          weights,
          token: accessTokenRef.current,
          signal: currentRequest.signal,
        });
        if (!currentRequest.isCurrent()) return;
        if (normalizeTicker(answer?.symbol) !== symbol || answer.range !== range || answer.interval !== chartInterval) {
          throw Object.assign(new Error('The answer was for another stock or period.'), { status: 200 });
        }
        setInsightsResult({ key: requestKey, payload: answer });
        setInsightsFailure(null);
      } catch (err) {
        if (!currentRequest.isCurrent()) return;
        setInsightsFailure({ key: requestKey, message: err.message, code: err.code, status: err.status });
      }
    };
    load();
    return () => requests.cancel();
  }, [ready, requestKey, symbol, range, chartInterval, strategy, forecastModel, initialCapital, weights]);

  const { payload, loading: insightsLoading, dimmed, error: insightsError } = selectInsightsView({
    result: insightsResult,
    failure: insightsFailure,
    requestKey,
    symbol,
  });
  // A new symbol has no numbers yet. The cards stay in place and show "--".
  const waiting = insightsLoading && !payload;
  const dimClass = dimmed ? 'opacity-50 transition-opacity' : 'transition-opacity';

  const notFound = !payload && insightsError?.code === 'SYMBOL_NOT_FOUND';
  // A suggestion disappears when it is chosen, and the focus with it: it goes on to the new heading.
  const headingRef = useRef(null);
  const wasNotFound = useRef(false);
  useEffect(() => {
    if (wasNotFound.current && !notFound && document.activeElement === document.body) headingRef.current?.focus({ preventScroll: true });
    wasNotFound.current = notFound;
  }, [notFound]);

  const loadedSymbol = lastLoadedSymbol(insightsResult);
  useEffect(() => {
    if (!shouldSavePreferences({ loaded: prefsLoaded, applied: ready })) return;
    savePreferences({ lastSymbol: loadedSymbol, lastRange: range, selectedIndicators, forecastModel, initialCapital });
  }, [prefsLoaded, ready, loadedSymbol, range, selectedIndicators, forecastModel, initialCapital, savePreferences]);

  const [recents, setRecents] = useState(loadRecents);
  const loadedName = companyName(insightsResult?.payload) ?? (picked?.symbol === loadedSymbol ? picked?.name : null);
  useEffect(() => {
    if (!loadedSymbol) return;
    setRecents((list) => {
      const next = addRecent(list, { symbol: loadedSymbol, name: loadedName });
      if (next !== list) saveRecents(next);
      return next;
    });
  }, [loadedSymbol, loadedName]);
  const otherRecents = useMemo(() => recents.filter((item) => item.symbol !== symbol), [recents, symbol]);

  // Labels next to a number come from the answer it arrived with, not from the
  // controls, which may already be set to something else.
  const stockData = payload?.history ?? NO_ROWS;
  const shownInterval = payload?.interval ?? chartInterval;
  const shownStrategy = strategyOf(payload?.indicator ?? strategy);
  const research = payload?.research ?? null;
  const currency = research?.metadata?.currency ?? payload?.quote?.currency ?? null;
  const simulation = simulationView(payload);

  const [record, setRecord] = useState(null); // answer of /accountability, filed under its request
  const recordRequest = `${symbol} ${refreshCount}`;
  useEffect(() => {
    if (!ready) return undefined;
    let cancelled = false;
    getAccountability(symbol)
      .then((answer) => answer, () => null)
      .then((answer) => { if (!cancelled) setRecord({ request: recordRequest, answer }); });
    return () => {
      cancelled = true;
    };
  }, [ready, symbol, recordRequest]);
  const shownRecord = { status: record?.request === recordRequest ? 'done' : 'loading', answer: record?.request === recordRequest ? record.answer : null };

  const [newsAnswer, setNewsAnswer] = useState(null); // see newsView
  const [newsTries, setNewsTries] = useState(0);
  const newsRequest = `${symbol} ${newsTries} ${refreshCount}`;
  useEffect(() => {
    if (!ready) return undefined;
    let cancelled = false;
    getNews(symbol)
      .then((answer) => ({ ...answer }), () => ({ failed: true }))
      .then((answer) => { if (!cancelled) setNewsAnswer({ ...answer, request: newsRequest }); });
    return () => {
      cancelled = true;
    };
  }, [ready, symbol, newsRequest]);
  const news = useMemo(() => newsView(newsAnswer, newsRequest), [newsAnswer, newsRequest]);

  // The forecast is daily. Answers without `modelBasis` made it from the bars on the
  // chart, so it is only daily when those are.
  const forecastPoints = useMemo(
    () => (payload?.modelBasis || payload?.interval === '1d'
      ? forecastForInterval(payload.forecast, payload.interval) : NO_ROWS),
    [payload],
  );

  // Pressing Compare or Refresh again asks for the same prices again.
  const compareWanted = Boolean(compareSymbol) && compareSymbol !== symbol;
  const compareRequest = JSON.stringify([compareSymbol, range, chartInterval, compareCount, refreshCount]);
  useEffect(() => {
    if (!ready || !compareWanted) return undefined;
    let cancelled = false;
    const file = (answer) => {
      if (!cancelled) setCompareAnswer({ request: compareRequest, symbol: compareSymbol, range, interval: chartInterval, ...answer });
    };
    getHistory(compareSymbol, { range, interval: chartInterval })
      .then((answer) => file({ history: answer?.history ?? [] }))
      .catch((error) => file({ error: error.message }));
    return () => {
      cancelled = true;
    };
  }, [ready, compareWanted, compareRequest, compareSymbol, range, chartInterval]);
  const { history: compareHistory, message: compareMessage } = selectCompareView({
    answer: compareAnswer, request: compareRequest, compareSymbol, symbol, payload,
  });
  const compare = useMemo(
    () => (compareHistory ? { symbol: compareSymbol, history: compareHistory } : null),
    [compareHistory, compareSymbol],
  );

  const submitCompare = (event) => {
    event.preventDefault();
    const ticker = normalizeTicker(compareInput);
    if (!ticker) return;
    setCompareSymbol(ticker);
    setCompareCount((count) => count + 1);
  };

  const removeCompare = (event) => {
    setCompareSymbol(null);
    setCompareInput('');
    // From the keyboard (no click count): this button goes away, so the focus moves to the field.
    if (event.detail === 0) event.currentTarget.form.elements['chart-compare'].focus();
  };

  const watchlist = (
    <WatchlistTable
      user={session?.user ?? user}
      accessToken={accessToken}
      activeSymbol={symbol}
      // Keeps the tab: a ticker can finish being added after another tab was opened.
      onSelectSymbol={(ticker) => showSymbol(ticker, null, {})}
    />
  );
  const past = trackRecord(shownRecord.answer, payload?.forecastModel);
  const trackNote = shownRecord.status === 'loading' ? null
    : past.unavailable ? 'Not available' : past.graded ? `${past.graded} checked` : 'None checked yet';
  const refresh = () => setRefreshCount((count) => count + 1);
  const chartNotes = [
    drawings.lines.length >= MAX_DRAWINGS ? `This chart has ${MAX_DRAWINGS} lines, the most it can hold. Delete one to draw another.`
      : drawingTool === 'horizontal' ? 'Click the chart to place the line.'
        : drawingTool ? 'Click the chart twice, once for each end of the line.' : '',
    compareMessage,
  ].filter(Boolean).join(' ');

  const chartCard = (
    <section aria-label="Price chart" className={PANEL}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <div role="group" aria-label="Period" className="-ml-1 flex flex-wrap">
          {CHART_PERIODS.map((period) => (
            <ToggleButton key={period.label} tick={false} pressed={range === period.range} onClick={() => goTo({ range: period.range })}>{period.label}</ToggleButton>
          ))}
        </div>
        <div role="group" aria-label="Show on the chart" className="flex flex-wrap">
          <ToggleButton pressed={showForecast} onClick={() => setShowForecast((v) => !v)}>Forecast</ToggleButton>
          <ToggleButton pressed={showSignals} onClick={() => setShowSignals((v) => !v)}>Signals</ToggleButton>
          <ToggleButton pressed={showHeadlines} onClick={() => setShowHeadlines((v) => !v)}>Headlines</ToggleButton>
        </div>
        <div id="chart-tools" className={`${toolsOpen ? 'flex' : 'hidden'} order-last flex-wrap items-center gap-x-4 gap-y-1 sm:order-none sm:flex`}>
          <div role="group" aria-label="Chart type" className="flex">
            <ToggleButton tick={false} pressed={chartType === 'candles'} onClick={() => setChartType('candles')}>Candles</ToggleButton>
            <ToggleButton tick={false} pressed={chartType === 'line'} onClick={() => setChartType('line')}>Line</ToggleButton>
          </div>
          <div role="group" aria-label="Draw a line" className="flex flex-wrap items-center">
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
              placeholder="SPY"
              autoComplete="off"
              className={`min-h-10 w-24 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-base text-zinc-100 placeholder:text-zinc-400 sm:min-h-8 sm:text-xs ${FOCUS}`}
            />
            <ToggleButton pressed={false} type="submit" disabled={!normalizeTicker(compareInput)}>Compare</ToggleButton>
            {compareSymbol ? <ToggleButton pressed={false} onClick={removeCompare}>Remove {compareSymbol}</ToggleButton> : null}
          </form>
        </div>
        <div className="flex gap-2 sm:ml-auto">
          <button type="button" aria-expanded={toolsOpen} aria-controls="chart-tools" onClick={() => setToolsOpen((v) => !v)} className={`sm:hidden ${BUTTON}`}>Chart tools</button>
          <button type="button" aria-disabled={insightsLoading} onClick={() => { if (!insightsLoading) refresh(); }} className={BUTTON}>Refresh</button>
          <button type="button" aria-haspopup="dialog" onClick={() => setSettingsOpen(true)} className={BUTTON}>Settings</button>
        </div>
      </div>
      <p role="status" className="min-h-5 text-xs leading-5 text-zinc-300">{[insightsLoading ? (dimmed ? 'Updating…' : 'Loading…') : '', chartNotes].filter(Boolean).join(' ')}</p>

      <PriceChart
        symbol={symbol}
        history={stockData}
        warmup={payload?.warmup}
        interval={shownInterval}
        indicators={selectedIndicators}
        forecast={showForecast ? forecastPoints : NO_ROWS}
        signals={showSignals ? payload?.signals : NO_ROWS}
        news={showHeadlines ? news.items : NO_ROWS}
        compare={compare}
        chartType={chartType}
        drawings={drawings.lines}
        onDrawingsChange={changeDrawings}
        tool={drawingTool}
        dimmed={dimmed}
      />
      <div className="mt-2 space-y-1 text-xs leading-relaxed text-zinc-400">
        <p>{pricesFrom(payload ?? undefined)}</p>
        {showForecast && payload?.forecast?.length && isIntraday(shownInterval) ? (
          <p>No forecast is drawn here: it has one price per day, and this chart shows minutes. Choose 1M or longer to see it.</p>
        ) : null}
        {showSignals && payload && shownStrategy ? (
          <p>Arrows are the buy and sell signals of the simulated strategy: {shownStrategy.label}. {payload.signalSummary?.buy ?? 0} buy and {payload.signalSummary?.sell ?? 0} sell in this period.</p>
        ) : null}
      </div>
    </section>
  );

  // Nothing has loaded for this stock and nothing is on its way: only the parts with their own source are left.
  const failed = !payload && !insightsLoading;
  const overview = notFound ? (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start">
      <NotFound symbol={symbol} message={insightsError.message} onSelect={showSymbol} />
      {watchlist}
    </div>
  ) : (
    <div className="space-y-4">
      <PriceHeading
        symbol={symbol}
        headingRef={headingRef}
        name={companyName(payload) ?? (picked?.symbol === symbol ? picked.name : recents.find((item) => item.symbol === symbol)?.name)}
        quote={payload?.quote}
        currency={payload?.quote?.currency ?? currency}
        loading={waiting}
        className={dimClass}
      />
      {insightsError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-red-400/40 bg-red-500/10 px-4 py-3 text-sm text-red-100">
          <p>{payload ? 'The figures could not be refreshed.' : `Prices for ${symbol} could not be loaded.`} {loadProblem(insightsError)}{payload ? ' The dimmed ones are from the last time it worked.' : ''}</p>
          <button type="button" onClick={() => { headingRef.current.focus({ preventScroll: true }); refresh(); }} className={BUTTON}>Try again</button>
        </div>
      ) : null}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_21rem] lg:grid-rows-[auto_1fr] lg:items-start">
        {failed ? null : chartCard}
        <div className="contents lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:flex lg:flex-col lg:gap-4">
          {failed ? null : (
            <>
              <div aria-busy={insightsLoading} className={dimClass}>
                <ScoreCard conviction={payload?.conviction} calculatedAt={payload?.generatedAt} pricesTo={modelDay(payload ?? undefined)} loading={waiting} />
              </div>
              <div aria-busy={insightsLoading} className={dimClass}>
                <ForecastCard
                  forecast={payload?.forecast}
                  model={payload?.forecastModel ?? forecastModel}
                  pricesTo={modelDay(payload ?? undefined)}
                  inputs={payload?.conviction?.inputs}
                  lastClose={payload?.conviction?.measurements?.close}
                  currency={currency}
                  directional={payload?.directional}
                  record={shownRecord}
                  loading={waiting}
                />
              </div>
            </>
          )}
          <NewsPanel key={symbol} symbol={symbol} state={news} onRetry={() => setNewsTries((count) => count + 1)} />
          <div className="order-last lg:order-none">{watchlist}</div>
        </div>

        <div className="min-w-0 space-y-4 lg:col-start-1">
          <FundamentalsCard symbol={symbol} refresh={refreshCount} />
          {payload ? (
            <div aria-busy={insightsLoading} className={`space-y-4 ${dimClass}`}>
              <MarketResearchPanel research={research} interval={shownInterval} compactView />
              <RegimePanel indicatorSnapshots={payload.indicatorSnapshots} volatility={research?.risk?.realizedVolatility20} interval={shownInterval} />
              <FoldedCard
                title="Simulated trading"
                note={simulation ? `${simulation.strategy.label}: ${simulation.missing ? 'no result' : formatChange(simulation.totalReturn)}` : null}
              >
                <SimulationPanel payload={payload} />
                <button type="button" aria-haspopup="dialog" onClick={() => setSettingsOpen(true)} className={`mt-3 ${BUTTON}`}>Change strategy or amount</button>
              </FoldedCard>
              <FoldedCard title="Track record of the forecasts" note={trackNote}>
                <TrackRecordPanel record={shownRecord} currency={currency} model={payload.forecastModel} />
              </FoldedCard>
              <RatingAuditPanel snapshot={payload} token={accessToken} />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-zinc-950 pb-12">
      <header className="z-20 border-b border-zinc-800 bg-zinc-950 sm:sticky sm:top-0">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2">
          <p className="text-base font-semibold text-zinc-100">Patterngrow</p>
          <div className="order-last w-full sm:order-none sm:w-auto sm:max-w-md sm:flex-1">
            <SymbolSearch shortcut recents={otherRecents} onSelect={showSymbol} />
          </div>
          <div className="ml-auto flex min-w-0 items-center gap-3">
            {user ? <p className="hidden max-w-56 truncate text-sm text-zinc-300 md:block">{user.user_metadata?.full_name ?? user.email}</p> : null}
            <button type="button" onClick={onSignOut} className={BUTTON}>Sign out</button>
          </div>
        </div>
        <nav aria-label="Sections" className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-3">
          {DASHBOARD_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-current={activeTab === tab.id ? 'page' : undefined}
              onClick={() => goTo({ tab: tab.id })}
              className={`min-h-10 shrink-0 border-b-2 px-2.5 text-sm transition focus-visible:-outline-offset-2 ${FOCUS} ${
                activeTab === tab.id ? 'border-amber-400 font-medium text-zinc-50' : 'border-transparent text-zinc-300 hover:text-zinc-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
          <Link to="/research" className={`flex min-h-10 shrink-0 items-center px-2.5 text-sm text-zinc-300 hover:text-zinc-50 focus-visible:-outline-offset-2 ${FOCUS}`}>Research</Link>
        </nav>
      </header>

      <main className="mx-auto max-w-7xl px-4 pt-4">
        {!ready ? <p role="status" className="text-sm text-zinc-300">Loading your settings…</p> : null}
        {ready && activeTab === 'overview' ? overview : null}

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
              onSelectSymbol={showSymbol}
            />
          </div>
        ) : null}

        {ready && activeTab === 'advanced' ? <AdvancedBacktest symbol={symbol} accessToken={accessToken} /> : null}

        {ready && activeTab === 'alerts' ? <AlertsPanel accessToken={accessToken} defaultSymbol={symbol} /> : null}

        {ready && activeTab === 'portfolio' ? <PortfolioPanel accessToken={accessToken} /> : null}
        {ready && activeTab === 'trading' ? <BrokerPanel accessToken={accessToken} defaultSymbol={symbol} /> : null}

        {ready && activeTab === 'assistant' ? <MiniAssistant accessToken={accessToken} symbol={symbol} /> : null}
      </main>

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={{ selectedIndicators, forecastModel, strategy, initialCapital }}
        onChange={changeSettings}
        weights={appliedWeights}
        onWeights={setAppliedWeights}
      />
      <footer className="mx-auto mt-8 max-w-7xl px-4 text-xs text-zinc-400"><p>Not financial advice.</p></footer>
    </div>
  );
}
