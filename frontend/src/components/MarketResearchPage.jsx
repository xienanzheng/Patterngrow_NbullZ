import { lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Card } from './Card';
import FundamentalsCard from './FundamentalsCard';
import LoadFailure from './LoadFailure';
import MarketOverviewPanel from './MarketOverviewPanel';
import MarketResearchPanel from './MarketResearchPanel';
import NotFound from './NotFound';
import OnDemand from './OnDemand';
import PageHeader from './PageHeader';
import PriceChart from './PriceChart';
import PriceHeading from './PriceHeading';
import RemoveButton from './RemoveButton';
import SectionTabs, { SectionPanel } from './SectionTabs';
import ToggleButton from './ToggleButton';
import { useRecents } from '../hooks/useRecents';
import { getMarketResearch, getProviderStatus } from '../services/api';
import { companyName, pricesFrom } from '../utils/analysisText';
import { loadProblem, normalizeTicker, selectInsightsView } from '../utils/dashboardState';
import { lastClose, RESEARCH_PERIODS, RESEARCH_TABS, savedViewName } from '../utils/researchText';
import {
  downloadResearchFile, historyCsv, normalizeWorkspace, readSavedViews, researchSnapshot, saveWorkspaceView, WORKSPACE_STORAGE_KEY, workspaceQuery,
} from '../utils/researchWorkspace';
import { BUTTON, FIELD, FOCUS, PANEL } from '../utils/ui';

const MarketComparisonPanel = lazy(() => import('./MarketComparisonPanel'));

const NO_ROWS = [];
const loadSavedViews = () => {
  try {
    return readSavedViews(window.localStorage);
  } catch {
    return []; // storage is blocked
  }
};

function Sources() {
  const [providers, setProviders] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    getProviderStatus(controller.signal)
      .then((answer) => setProviders(answer.providers))
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  return (
    <Card title="Where the figures come from">
      {failed ? <p role="alert" className="text-sm text-zinc-300">The list of sources could not be loaded.</p> : null}
      {!failed && !providers ? <p className="text-sm text-zinc-400">Loading…</p> : null}
      {providers ? (
        <ul className="divide-y divide-zinc-800">
          {providers.map((provider) => (
            <li key={provider.id} className="py-2 text-sm">
              <p className="font-medium text-zinc-100">{provider.name}: <span className="font-normal text-zinc-300">{provider.configured ? provider.role.toLowerCase() : 'not set up'}</span></p>
              <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{provider.notes}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

/** Daily prices of one symbol, open to everyone. The address holds the symbol, period and tab. */
export default function MarketResearchPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const workspace = normalizeWorkspace(Object.fromEntries(searchParams));
  const { symbol, benchmark, range, view } = workspace;
  const workspaceKey = workspaceQuery(workspace);

  const [result, setResult] = useState(null); // see selectInsightsView
  const [failure, setFailure] = useState(null);
  const [refreshCount, setRefreshCount] = useState(0);
  const requestKey = JSON.stringify([symbol, range, refreshCount]);
  useEffect(() => {
    const controller = new AbortController();
    setFailure(null);
    getMarketResearch(symbol, { range, interval: '1d', signal: controller.signal })
      .then((payload) => { if (!controller.signal.aborted) setResult({ key: requestKey, payload }); })
      .catch(({ message, code, status }) => { if (!controller.signal.aborted) setFailure({ key: requestKey, message, code, status }); });
    return () => controller.abort();
  }, [requestKey, symbol, range]);
  const { payload, loading, dimmed, error } = selectInsightsView({ result, failure, requestKey, symbol });
  const notFound = !payload && error?.code === 'SYMBOL_NOT_FOUND';
  const refresh = () => { if (!loading) setRefreshCount((count) => count + 1); };

  const headingRef = useRef(null);
  const [picked, setPicked] = useState(null); // the company name chosen in a search: { symbol, name }
  const loadedSymbol = normalizeTicker(result?.payload?.symbol);
  const loadedName = companyName(result?.payload) ?? (picked?.symbol === loadedSymbol ? picked?.name : null);
  const recents = useRecents(loadedSymbol, loadedName);
  const otherRecents = useMemo(() => recents.without(symbol), [recents, symbol]);

  const [message, setMessage] = useState('');
  const [shareUrl, setShareUrl] = useState('');
  useEffect(() => { setMessage(''); setShareUrl(''); }, [workspaceKey]);
  const open = (change) => setSearchParams(workspaceQuery({ ...workspace, ...change }));
  const openSymbol = (next, name = null) => {
    const ticker = normalizeTicker(next);
    if (!ticker) return;
    if (name) setPicked({ symbol: ticker, name });
    open({ symbol: ticker });
    window.scrollTo({ top: 0 });
  };

  const [savedViews, setSavedViews] = useState(loadSavedViews);
  const saveViews = (views, done) => {
    setSavedViews(views);
    try {
      window.localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(views));
      setMessage(done);
    } catch {
      setMessage(`${done} This browser does not store it, so it is gone when the page closes.`);
    }
  };
  const copyLink = async () => {
    const url = new URL(window.location.href);
    url.search = workspaceKey;
    try {
      await navigator.clipboard.writeText(url.href);
      setMessage('Link copied.');
    } catch {
      setMessage('Copy this link:');
      setShareUrl(url.href);
    }
  };

  const history = payload?.history ?? NO_ROWS;
  const { quality, metadata } = payload?.research ?? {};
  const dimClass = dimmed ? 'opacity-50 transition-opacity' : 'transition-opacity';
  const file = (extension) => `${symbol}-${payload.range}-daily.${extension}`;
  const period = (
    <div role="group" aria-label="Period" className="-ml-1 flex flex-wrap">
      {RESEARCH_PERIODS.map((item) => (
        <ToggleButton key={item.range} tick={false} pressed={range === item.range} onClick={() => open({ range: item.range })}>{item.label}</ToggleButton>
      ))}
    </div>
  );

  const views = {
    price: () => (
      <div className="space-y-4">
        {payload || loading ? (
          <section aria-label="Price chart" aria-busy={loading} className={PANEL}>
            <div className="flex items-center justify-between gap-2">
              {period}
              <button type="button" aria-disabled={loading} onClick={refresh} className={BUTTON}>Refresh</button>
            </div>
            <p role="status" className="min-h-5 text-xs leading-5 text-zinc-300">{loading ? (dimmed ? 'Updating…' : 'Loading…') : ''}</p>
            <PriceChart symbol={symbol} history={history} interval="1d" dimmed={dimmed} />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <p className="text-xs text-zinc-400">{pricesFrom({ dataSource: quality?.source, history, interval: '1d' })}</p>
              {payload ? (
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => downloadResearchFile(historyCsv(payload), file('csv'), 'text/csv;charset=utf-8')} className={BUTTON}>Download CSV</button>
                  <button type="button" onClick={() => downloadResearchFile(JSON.stringify(researchSnapshot(payload, workspace), null, 2), file('json'), 'application/json')} className={BUTTON}>Download JSON</button>
                </div>
              ) : null}
            </div>
          </section>
        ) : null}
        <div className={dimClass}><MarketResearchPanel research={payload?.research} /></div>
      </div>
    ),
    compare: () => <OnDemand><MarketComparisonPanel symbol={symbol} benchmark={benchmark} range={range} period={period} onBenchmarkChange={(next) => open({ benchmark: next })} /></OnDemand>,
    fundamentals: () => <FundamentalsCard symbol={symbol} />,
    sources: () => <Sources />,
  };

  return (
    <div className="min-h-screen bg-zinc-950 pb-12">
      <PageHeader recents={otherRecents} onSelect={openSymbol} actions={<Link to="/dashboard" className={BUTTON}>Dashboard</Link>}>
        <SectionTabs tabs={RESEARCH_TABS} active={view} onChange={(next) => open({ view: next })} />
      </PageHeader>

      <main className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)] gap-4 px-4 pt-4 lg:grid-cols-[minmax(0,1fr)_23rem] lg:items-start">
        <div className="min-w-0 space-y-4">
          {notFound ? <NotFound symbol={symbol} message={error.message} onSelect={openSymbol} /> : (
            <>
              <PriceHeading
                symbol={symbol}
                name={companyName(payload) ?? (picked?.symbol === symbol ? picked.name : recents.nameOf(symbol))}
                headingRef={headingRef}
                quote={lastClose(history)}
                currency={metadata?.currency}
                loading={loading}
                className={dimClass}
              />
              {error ? (
                <LoadFailure onRetry={() => { headingRef.current.focus({ preventScroll: true }); refresh(); }}>
                  {payload ? 'The prices could not be refreshed.' : `Prices for ${symbol} could not be loaded.`} {loadProblem(error)}{payload ? ' The dimmed ones are from the last time it worked.' : ''}
                </LoadFailure>
              ) : null}
              <SectionPanel id={view}>{views[view]()}</SectionPanel>
            </>
          )}
        </div>

        <div className="min-w-0 space-y-4">
          <MarketOverviewPanel onSelectSymbol={openSymbol} />
          <Card title="Saved views">
            {savedViews.length ? (
              <ul className="mb-3 divide-y divide-zinc-800">
                {savedViews.map((item) => {
                  const key = workspaceQuery(item);
                  const name = savedViewName(item);
                  return (
                    <li key={key} className="flex items-center justify-between gap-2">
                      <button type="button" aria-current={key === workspaceKey || undefined} onClick={() => open(item)} className={`min-h-10 min-w-0 flex-1 rounded-md text-left text-sm text-zinc-200 hover:text-amber-300 aria-[current]:text-amber-200 ${FOCUS}`}>{name}</button>
                      <RemoveButton name={name} onRemove={() => saveViews(savedViews.filter((saved) => workspaceQuery(saved) !== key), 'View removed.')} />
                    </li>
                  );
                })}
              </ul>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => saveViews(saveWorkspaceView(savedViews, workspace), 'View saved in this browser.')} className={BUTTON}>Save this view</button>
              <button type="button" onClick={copyLink} className={BUTTON}>Copy link</button>
            </div>
            <p role="status" className={message ? 'mt-2 text-sm text-zinc-200' : 'sr-only'}>{message}</p>
            {shareUrl ? <input aria-label="Link to this view" readOnly value={shareUrl} onFocus={(event) => event.target.select()} className={`mt-2 ${FIELD}`} /> : null}
          </Card>
        </div>
      </main>
      <footer className="mx-auto mt-8 max-w-7xl px-4 text-xs text-zinc-400"><p>Not financial advice.</p></footer>
    </div>
  );
}
