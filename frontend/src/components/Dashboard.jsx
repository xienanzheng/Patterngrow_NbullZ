import { lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Card, FoldedCard } from './Card';
import ForecastCard from './ForecastCard';
import FundamentalsCard from './FundamentalsCard';
import LoadFailure from './LoadFailure';
import MarketResearchPanel from './MarketResearchPanel';
import MyPage from './MyPage';
import NewsPanel from './NewsPanel';
import NotFound from './NotFound';
import OnDemand from './OnDemand';
import PageHeader from './PageHeader';
import PredictionForm from './PredictionForm';
import PriceChart from './PriceChart';
import PriceHeading from './PriceHeading';
import RatingAuditPanel from './RatingAuditPanel';
import RegimePanel from './RegimePanel';
import ScoreCard from './ScoreCard';
import SectionTabs, { PLAIN_TAB, SectionPanel, TAB } from './SectionTabs';
import SettingsDrawer from './SettingsDrawer';
import ToggleButton from './ToggleButton';
import TrackRecordPanel from './TrackRecordPanel';
import WatchlistTable from './WatchlistTable';
import { useOneRequest } from '../hooks/useOneRequest';
import { usePredictions } from '../hooks/usePredictions';
import { useRecents } from '../hooks/useRecents';
import { useSecondOpinion } from '../hooks/useSecondOpinion';
import { useUserPreferences } from '../hooks/useUserPreferences';
import { useWatchlist } from '../hooks/useWatchlist';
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
  forecastForInterval,
  intervalForRange,
  lastLoadedSymbol,
  loadProblem,
  loadStrategy,
  mergeAccountSettings,
  mergeInitialState,
  normalizeTicker,
  parseDashboardUrl,
  readSignIn,
  saveStrategy,
  selectCompareView,
  selectInsightsView,
  shouldSavePreferences,
  signOutAfter,
  stockToLoad,
} from '../utils/dashboardState';
import { DRAWING_TOOLS, loadDrawings, MAX_DRAWINGS, saveDrawings } from '../utils/drawings';
import { formatChange } from '../utils/format';
import { newsView } from '../utils/news';
import {
  loadSecondOpinionShown, opinionForInterval, saveSecondOpinionShown, SECOND_OPINION_NAME, secondOpinionView,
} from '../utils/secondOpinion';
import { BUTTON, FOCUS, PANEL } from '../utils/ui';

// Downloaded when they are first shown.
const AdvancedBacktest = lazy(() => import('./AdvancedBacktest'));
const AlertsPanel = lazy(() => import('./AlertsPanel'));
const BrokerPanel = lazy(() => import('./BrokerPanel'));
const MetadataExplorer = lazy(() => import('./MetadataExplorer'));
const MiniAssistant = lazy(() => import('./MiniAssistant'));
const PortfolioPanel = lazy(() => import('./PortfolioPanel'));
const PracticePanel = lazy(() => import('./PracticePanel'));
const SimulationPanel = lazy(() => import('./SimulationPanel'));

const NO_ROWS = [];
// Sections that are only hidden after they were opened, so results, filters and typed text survive a tab switch.
const KEPT_TABS = ['home', 'metadata', 'advanced', 'trading', 'assistant'];

export default function Dashboard({ user, session, onSignOut }) {
  const accessToken = session?.access_token;
  const location = useLocation();
  const navigate = useNavigate();
  const {
    preferences,
    loading: prefsLoading,
    loaded: prefsLoaded,
    problem: prefsProblem,
    kept: prefsKept,
    save: savePreferences,
    send: sendPreferences,
    giveAccount,
  } = useUserPreferences(accessToken);

  // Tab, symbol and range live in the address bar. The other settings start from
  // the saved preferences; `settingChanges` holds only what was changed on this page.
  const [settingChanges, setSettingChanges] = useState({});
  const [browser] = useState(() => ({ strategy: loadStrategy(user.id), secondOpinion: loadSecondOpinionShown(user.id) }));
  const account = useMemo(() => mergeAccountSettings({ preferences, browser }), [preferences, browser]);
  const {
    tab: activeTab, symbol, range, selectedIndicators, initialCapital,
    horizonDays, secondOpinion, scoreWeights,
    strategy, // what the simulated trading follows; the indicators on the chart do not change it
  } = useMemo(
    () => ({
      ...mergeInitialState({ url: parseDashboardUrl(location.search), preferences, defaults: DASHBOARD_DEFAULTS }),
      ...account.settings,
      ...settingChanges,
    }),
    [location.search, preferences, account, settingChanges],
  );
  // Not before the load: until then the account seems to lack everything this browser has.
  useEffect(() => {
    if (prefsLoaded) giveAccount(account.toGive);
  }, [prefsLoaded, account, giveAccount]);
  const changeSettings = (change) => {
    if (change.strategy) saveStrategy(user.id, change.strategy);
    if (change.secondOpinion != null) saveSecondOpinionShown(user.id, change.secondOpinion);
    giveAccount(change);
    setSettingChanges((prev) => ({ ...prev, ...change }));
  };
  const chartInterval = intervalForRange(range);
  // Until the saved settings have arrived (or failed to), loading a stock would load the wrong one.
  const ready = !prefsLoading;
  const [openedStock, setOpenedStock] = useState(null); // see stockToLoad
  const { opened, wanted } = stockToLoad(openedStock, { tab: activeTab, symbol, range });
  if (opened !== openedStock) setOpenedStock(opened);
  const stockReady = ready && wanted;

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
  const showSymbol = (raw, name = null) => {
    const ticker = selectSymbol(raw, { tab: 'overview' });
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

  // What the sign-in page of a broker led to. It leaves the address at once, so opening the page again does not tell it again.
  const [signIn] = useState(() => readSignIn(location.search));
  useEffect(() => {
    if (readSignIn(location.search)) navigate(changeDashboardUrl(location.search, {}), { replace: true });
  }, [location.search, navigate]);

  const [signingOut, runSignOut] = useOneRequest(); // it can wait two seconds for a save
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false); // on phones; wider screens always show the tools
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
    if (lines.length > drawings.lines.length) setDrawingTool(null); // one line for each press of a tool
  };
  const [compareInput, setCompareInput] = useState('');
  const [compareSymbol, setCompareSymbol] = useState(null);
  const [compareCount, setCompareCount] = useState(0); // presses of Compare
  const [compareAnswer, setCompareAnswer] = useState(null); // see selectCompareView

  const [openedTabs, setOpenedTabs] = useState([]);
  if (KEPT_TABS.includes(activeTab) && !openedTabs.includes(activeTab)) setOpenedTabs([...openedTabs, activeTab]);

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
    () => JSON.stringify(Object.fromEntries(Object.entries(scoreWeights).map(([key, value]) => [key, value / 100]))),
    [scoreWeights],
  );
  const requestKey = JSON.stringify([
    symbol, range, chartInterval, strategy, initialCapital, weights, refreshCount,
  ]);

  useEffect(() => {
    if (!stockReady) return undefined;
    const requests = insightsRequests.current;
    const currentRequest = requests.start();
    setInsightsFailure(null);
    const load = async () => {
      try {
        const answer = await getInsights(symbol, {
          range,
          interval: chartInterval,
          indicator: strategy,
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
  }, [stockReady, requestKey, symbol, range, chartInterval, strategy, initialCapital, weights]);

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
  const openedRange = opened?.range; // My page has a period in its address too, from an earlier stock
  useEffect(() => {
    if (!shouldSavePreferences({ loaded: prefsLoaded, applied: ready })) return;
    savePreferences({ lastSymbol: loadedSymbol, lastRange: openedRange, selectedIndicators, initialCapital });
    // `settingChanges` is listed because a setting that went to giveAccount has to start a save too.
  }, [prefsLoaded, ready, settingChanges, loadedSymbol, openedRange, selectedIndicators, initialCapital, savePreferences]);

  const loadedName = companyName(insightsResult?.payload) ?? (picked?.symbol === loadedSymbol ? picked?.name : null);
  const recents = useRecents(loadedSymbol, loadedName);
  const otherRecents = useMemo(() => recents.without(symbol), [recents, symbol]);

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
    if (!stockReady) return undefined;
    let cancelled = false;
    getAccountability(symbol, accessTokenRef.current)
      .then((answer) => answer, () => null)
      .then((answer) => { if (!cancelled) setRecord({ request: recordRequest, answer }); });
    return () => {
      cancelled = true;
    };
  }, [stockReady, symbol, recordRequest]);
  const shownRecord = { status: record?.request === recordRequest ? 'done' : 'loading', answer: record?.request === recordRequest ? record.answer : null };

  const [newsAnswer, setNewsAnswer] = useState(null); // see newsView
  const [newsTries, setNewsTries] = useState(0);
  const newsRequest = `${symbol} ${newsTries} ${refreshCount}`;
  useEffect(() => {
    if (!stockReady) return undefined;
    let cancelled = false;
    getNews(symbol)
      .then((answer) => ({ ...answer }), () => ({ failed: true }))
      .then((answer) => { if (!cancelled) setNewsAnswer({ ...answer, request: newsRequest }); });
    return () => {
      cancelled = true;
    };
  }, [stockReady, symbol, newsRequest]);
  const news = useMemo(() => newsView(newsAnswer, newsRequest), [newsAnswer, newsRequest]);

  // The forecast is daily. Answers without `modelBasis` made it from the bars on the
  // chart, so it is only daily when those are.
  const forecastPoints = useMemo(
    () => (payload?.modelBasis || payload?.interval === '1d'
      ? forecastForInterval(payload.forecast, payload.interval) : NO_ROWS),
    [payload],
  );

  const second = useSecondOpinion(symbol, { shown: secondOpinion, ready: stockReady, refresh: refreshCount, token: accessToken });
  const modelBasis = payload?.modelBasis;
  const { opinion = null, missing: opinionMissing } = useMemo(
    () => (second.loaded ? secondOpinionView(symbol, second.saved, modelBasis) : {}),
    [second.loaded, second.saved, symbol, modelBasis],
  );
  const chartOpinion = useMemo(() => opinionForInterval(opinion, forecastPoints, shownInterval), [opinion, forecastPoints, shownInterval]);

  // Pressing Compare or Refresh again asks for the same prices again.
  const compareWanted = Boolean(compareSymbol) && compareSymbol !== symbol;
  const compareRequest = JSON.stringify([compareSymbol, range, chartInterval, compareCount, refreshCount]);
  useEffect(() => {
    if (!stockReady || !compareWanted) return undefined;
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
  }, [stockReady, compareWanted, compareRequest, compareSymbol, range, chartInterval]);
  const { history: compareHistory, message: compareMessage } = selectCompareView({
    answer: compareAnswer, request: compareRequest, compareSymbol, symbol, payload,
  });
  const compare = useMemo(
    () => (compareHistory ? { symbol: compareSymbol, history: compareHistory } : null),
    [compareHistory, compareSymbol],
  );

  const openTab = (tab) => {
    goTo({ tab });
    window.scrollTo({ top: 0 });
  };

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

  const predictions = usePredictions(accessToken);
  const watchlist = useWatchlist(accessToken, activeTab !== 'home');
  const compactWatchlist = (
    <WatchlistTable
      compact
      watchlist={watchlist}
      activeSymbol={symbol}
      current={loadedSymbol === symbol ? symbol : null}
      onSelect={showSymbol}
      onOpenTab={() => openTab('watchlist')}
    />
  );
  const past = trackRecord(shownRecord.answer, payload?.forecastModel);
  const trackNote = shownRecord.status === 'loading' ? null
    : past.unavailable ? 'Not available' : past.graded ? `${past.graded} checked` : shownRecord.answer.rows.length ? 'Other methods only' : 'None checked yet';
  const refresh = () => setRefreshCount((count) => count + 1);
  const chartNotes = [
    drawings.lines.length >= MAX_DRAWINGS ? `This chart has ${MAX_DRAWINGS} lines, the most it can hold. Delete one to draw another.`
      : drawingTool === 'horizontal' ? 'Click the chart to place the line. Escape cancels.'
        : drawingTool ? 'Click the chart twice, once for each end of the line. Escape cancels.' : '',
    second.loading ? 'Loading the second opinion…' : opinionMissing,
    compareMessage,
  ].filter(Boolean).join(' ');

  const chartCard = (
    <section aria-label="Price chart" onKeyDown={(event) => { if (event.key === 'Escape') setDrawingTool(null); }} className={PANEL}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <div role="group" aria-label="Period" className="-ml-1 flex flex-wrap">
          {CHART_PERIODS.map((period) => (
            <ToggleButton key={period.label} tick={false} pressed={range === period.range} onClick={() => goTo({ range: period.range })}>{period.label}</ToggleButton>
          ))}
        </div>
        <div role="group" aria-label="Show on the chart" className="flex flex-wrap gap-1">
          <ToggleButton pressed={showForecast} onClick={() => setShowForecast((v) => !v)}>80% range</ToggleButton>
          <ToggleButton pressed={secondOpinion} onClick={() => changeSettings({ secondOpinion: !secondOpinion })}>{SECOND_OPINION_NAME}</ToggleButton>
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
      <p role="status" className="min-h-7 py-1 text-xs leading-5 text-zinc-300">{[insightsLoading ? (dimmed ? 'Updating…' : 'Loading…') : '', chartNotes].filter(Boolean).join(' ')}</p>

      <PriceChart
        symbol={symbol}
        history={stockData}
        warmup={payload?.warmup}
        interval={shownInterval}
        indicators={selectedIndicators}
        forecast={showForecast ? forecastPoints : NO_ROWS}
        secondOpinion={chartOpinion}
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
        {isIntraday(shownInterval) && ((showForecast && payload?.forecast?.length) || opinion) ? (
          <p>No forecast is drawn here: it is made per day, and this chart shows minutes. Choose 1M or longer to see it.</p>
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
      {compactWatchlist}
    </div>
  ) : (
    <div className="space-y-4">
      <PriceHeading
        symbol={symbol}
        headingRef={headingRef}
        name={companyName(payload) ?? (picked?.symbol === symbol ? picked.name : recents.nameOf(symbol))}
        quote={payload?.quote}
        currency={payload?.quote?.currency ?? currency}
        loading={waiting}
        className={dimClass}
      />
      {insightsError ? (
        <LoadFailure onRetry={() => { headingRef.current.focus({ preventScroll: true }); refresh(); }}>
          {payload ? 'The figures could not be refreshed.' : `Prices for ${symbol} could not be loaded.`} {loadProblem(insightsError)}{payload ? ' The dimmed ones are from the last time it worked.' : ''}
        </LoadFailure>
      ) : null}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_21rem] lg:grid-rows-[auto_1fr] lg:items-start">
        {failed ? null : chartCard}
        <div className="contents lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:flex lg:flex-col lg:gap-4">
          {failed ? null : (
            <>
              <div aria-busy={insightsLoading} className={dimClass}>
                <ScoreCard symbol={symbol} conviction={payload?.conviction} calculatedAt={payload?.generatedAt} pricesTo={modelDay(payload ?? undefined)} refresh={refreshCount} accessToken={accessToken} loading={waiting} />
              </div>
              <div aria-busy={insightsLoading} className={dimClass}>
                <ForecastCard
                  forecast={payload?.forecast}
                  model={payload?.forecastModel}
                  pricesTo={modelDay(payload ?? undefined)}
                  inputs={payload?.forecastInputs}
                  currency={currency}
                  record={shownRecord}
                  opinion={opinion}
                  loading={waiting}
                />
              </div>
              <Card title="Your call">
                <PredictionForm key={symbol} symbol={symbol} horizonDays={horizonDays} predictions={predictions} />
              </Card>
            </>
          )}
          <NewsPanel key={symbol} symbol={symbol} state={news} onRetry={() => setNewsTries((count) => count + 1)} />
          <div className="order-last lg:order-none">{compactWatchlist}</div>
        </div>

        <div className="min-w-0 space-y-4 lg:col-start-1">
          <FundamentalsCard symbol={symbol} refresh={refreshCount} />
          {payload ? (
            <div aria-busy={insightsLoading} className={`space-y-4 ${dimClass}`}>
              <MarketResearchPanel research={research} interval={shownInterval} compactView />
              <RegimePanel indicatorSnapshots={payload.indicatorSnapshots} research={research} interval={shownInterval} />
              <FoldedCard
                title="Simulated trading"
                note={simulation ? `${simulation.strategy.label}: ${simulation.missing ? 'no result' : formatChange(simulation.totalReturn)}` : null}
              >
                <OnDemand><SimulationPanel payload={payload} /></OnDemand>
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

  const sections = {
    home: () => (
      <MyPage
        shown={activeTab === 'home'}
        accessToken={accessToken}
        watchlist={watchlist}
        predictions={predictions}
        preferences={{ horizonDays, secondOpinion, strategy }}
        preferencesProblem={prefsProblem}
        preferencesKept={prefsKept}
        onPreferences={changeSettings}
        onOpenSettings={() => setSettingsOpen(true)}
        onSelect={showSymbol}
        onOpenTab={openTab}
      />
    ),
    overview: () => overview,
    watchlist: () => <WatchlistTable watchlist={watchlist} activeSymbol={symbol} onSelect={showSymbol} />,
    metadata: () => <MetadataExplorer symbol={symbol} symbolMetadata={payload?.metadata ?? null} accessToken={accessToken} onSelectSymbol={showSymbol} />,
    advanced: () => <AdvancedBacktest symbol={symbol} accessToken={accessToken} />,
    alerts: () => <AlertsPanel accessToken={accessToken} defaultSymbol={symbol} />,
    portfolio: () => <PortfolioPanel accessToken={accessToken} />,
    trading: () => (
      <div className="space-y-4">
        <BrokerPanel accessToken={accessToken} defaultSymbol={symbol} signIn={signIn} shown={activeTab === 'trading'} />
        <PracticePanel accessToken={accessToken} shown={activeTab === 'trading'} />
      </div>
    ),
    assistant: () => <MiniAssistant accessToken={accessToken} symbol={symbol} />,
  };

  return (
    <div className="min-h-screen bg-zinc-950 pb-12">
      <PageHeader
        recents={otherRecents}
        onSelect={showSymbol}
        actions={(
          <>
            {user ? <p className="hidden max-w-56 truncate text-sm text-zinc-300 md:block">{user.user_metadata?.full_name ?? user.email}</p> : null}
            <button type="button" aria-disabled={signingOut} onClick={() => runSignOut(() => signOutAfter(sendPreferences(), onSignOut))} className={BUTTON}>{signingOut ? 'Signing out…' : 'Sign out'}</button>
          </>
        )}
      >
        <SectionTabs tabs={DASHBOARD_TABS} active={activeTab} onChange={(tab) => goTo({ tab })}>
          <Link to="/research" className={`${TAB} ${PLAIN_TAB}`}>Research</Link>
        </SectionTabs>
      </PageHeader>

      <main className="mx-auto max-w-7xl px-4 pt-4">
        {!ready ? <p role="status" className="text-sm text-zinc-300">Loading your settings…</p> : null}
        {ready ? DASHBOARD_TABS.map(({ id }) => {
          const shown = id === activeTab;
          if (!shown && !openedTabs.includes(id)) return null;
          return <SectionPanel key={id} id={id} hidden={!shown}><OnDemand>{sections[id]()}</OnDemand></SectionPanel>;
        }) : null}
      </main>

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={{ selectedIndicators, strategy, initialCapital, scoreWeights }}
        problem={prefsProblem}
        onChange={changeSettings}
      />
      <footer className="mx-auto mt-8 max-w-7xl px-4 text-xs text-zinc-400"><p>Not financial advice.</p></footer>
    </div>
  );
}
