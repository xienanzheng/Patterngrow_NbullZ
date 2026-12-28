import { useEffect, useRef, useState } from 'react';
import { Card, RetryButton } from './Card';
import HoldingsCard from './HoldingsCard';
import MarketOverviewPanel from './MarketOverviewPanel';
import MyStocks from './MyStocks';
import PredictionsCard from './PredictionsCard';
import PreferencesCard from './PreferencesCard';
import { useAccountData } from '../hooks/useAccountData';
import { getHome, getHomeStocks, markHomeSeen } from '../services/api';
import { eventText } from '../utils/alerts';
import { formatMoment } from '../utils/format';
import { attentionList, failedText, isInUse, periodText, symbolsOf, uncheckedText, visitAfter } from '../utils/home';
import { BUTTON, FOCUS } from '../utils/ui';

const NONE = [];

function SinceLastVisit({ home, onOpenTab }) {
  const { data, error, reload } = home;
  const lost = data?.missing.includes('alerts');
  const kept = data?.kept?.includes('alerts');
  return (
    <Card title="Since your last visit" aside={data?.alerts.length ? <button type="button" onClick={() => onOpenTab('alerts')} className={BUTTON}>Open alerts</button> : null}>
      {!data && !error ? <p className="text-sm text-zinc-400">Loading…</p> : null}
      {error || lost || kept ? (
        <div className="mb-3">
          <p role="alert" className="text-sm text-zinc-300">{failedText('Your alerts', data && !lost)} {error}</p>
          <RetryButton onRetry={reload} />
        </div>
      ) : null}
      {data && !lost ? (
        <>
          {data.alerts.length ? (
            <ul className="divide-y divide-zinc-800 text-sm">
              {data.alerts.map((alert) => (
                <li key={alert.id} className="py-2">
                  <p className="text-zinc-100">{eventText(alert.message)}</p>
                  <p className="mt-0.5 text-xs text-zinc-400">{formatMoment(alert.triggeredAt)}</p>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-zinc-300">No alert has gone off.</p>}
          <p className="mt-2 text-xs text-zinc-400">{periodText(data)}</p>
        </>
      ) : null}
    </Card>
  );
}

/** `problem` is what uncheckedText gives. */
function LookFirst({ lines, loading, problem, onRetry, onSelect }) {
  return (
    <Card title="Look at these first">
      {lines.length ? (
        <ul className="divide-y divide-zinc-800 text-sm">
          {lines.map(({ symbol, reason }) => (
            <li key={symbol}>
              <button type="button" onClick={() => onSelect(symbol)} className={`group flex min-h-11 w-full flex-wrap items-center gap-x-3 rounded-md px-1 py-1 text-left ${FOCUS}`}>
                <span className="font-semibold text-zinc-100 group-hover:text-amber-300">{symbol}</span>{' '}
                <span className="text-zinc-300">{reason}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {loading ? <p className="text-sm text-zinc-400">Loading…</p> : null}
      {problem ? (
        <div className={lines.length ? 'mt-3' : ''}>
          <p role="alert" className="text-sm text-zinc-300">{problem}</p>
          <RetryButton onRetry={onRetry} />
        </div>
      ) : null}
      {!lines.length && !loading && !problem ? (
        <p className="text-sm text-zinc-300">Nothing right now. Alerts that went off, calls that end within three trading days and unusually large moves show up here.</p>
      ) : null}
    </Card>
  );
}

/** Whether the browser tab of this site is the one in front. */
function useInFront() {
  const [inFront, setInFront] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const look = () => setInFront(document.visibilityState === 'visible');
    look();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, []);
  return inFront;
}

/**
 * The first page after signing in. Every card has its own request, so a slow or failed one does not hold up the others. Only
 * what is about the saved stocks waits for the watchlist, until it has arrived or failed. The server gives up on it after
 * five seconds.
 * It stays in place behind another section: `shown` is whether it is open now, and each opening loads it again.
 * `predictions` is what usePredictions gives. `preferencesProblem` says why the account does not keep the preferences,
 * and `preferencesKept` is true once it is known to.
 */
export default function MyPage({
  shown, accessToken, watchlist, predictions, preferences, preferencesProblem, preferencesKept, onPreferences, onOpenSettings, onSelect, onOpenTab,
}) {
  // Both wait for the watchlist, because the first answer would look like a change of it and load them twice.
  const listed = Boolean(watchlist.rows || watchlist.error);
  const saved = `${symbolsOf(watchlist.rows)} ${watchlist.unread}`;
  // Nobody sees the alerts in a browser tab that is not in front, so they are not asked for there, and no visit counts.
  const seen = useInFront() && shown;
  const home = useAccountData(getHome, accessToken, seen && listed, saved);
  const stocks = useAccountData(getHomeStocks, accessToken, shown && listed, saved);
  const { reload: reloadCalls } = predictions;

  const visit = useRef({ before: null, seen: false });
  useEffect(() => {
    const wasCounted = visit.current.seen;
    visit.current = visitAfter(visit.current, { shown: seen, data: home.data });
    if (wasCounted || !visit.current.seen) return;
    markHomeSeen(accessToken).catch(() => {}); // the next visit then starts from an older one, which hides nothing
  }, [seen, home.data, accessToken]);

  // The dashboard has loaded the calls already. Coming back reads them again.
  const wasHidden = useRef(false);
  useEffect(() => {
    if (shown && wasHidden.current) reloadCalls();
    wasHidden.current = !shown;
  }, [shown, reloadCalls]);

  const lines = attentionList({
    stocks: stocks.data?.rows ?? NONE,
    alerts: home.data?.alerts ?? NONE,
    predictions: predictions.rows ?? NONE,
    today: new Date().toLocaleDateString('sv-SE'), // the reader's own day, written YYYY-MM-DD
  });
  const calls = { data: predictions.rows && predictions, error: predictions.error, reload: reloadCalls };
  const parts = [home, calls, stocks];

  // A new account sees one sentence and the search field instead of empty cards. Once the cards are there they stay.
  const [inUse, setInUse] = useState(false);
  if (!inUse && isInUse({ home, stocks, predictions: calls })) setInUse(true);

  return (
    <div className="space-y-4">
      {inUse ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2 lg:items-start">
          <SinceLastVisit home={home} onOpenTab={onOpenTab} />
          <LookFirst
            lines={lines}
            loading={parts.some(({ data, error }) => !data && !error)}
            problem={uncheckedText({ home, stocks, predictions: calls })}
            onRetry={() => parts.forEach((part) => part.reload())}
            onSelect={onSelect}
          />
        </div>
      ) : null}
      <MyStocks
        stocks={stocks}
        home={home}
        horizonDays={preferences.horizonDays}
        showSecondOpinion={preferences.secondOpinion}
        message={watchlist.message}
        onAdd={watchlist.add}
        onSelect={onSelect}
        onOpenTab={onOpenTab}
      />
      <HoldingsCard shown={shown} accessToken={accessToken} watchlist={watchlist} onInUse={setInUse} onSelect={onSelect} onOpenTab={onOpenTab} />
      {inUse ? (
        <>
          <PredictionsCard shown={shown} predictions={predictions} stocks={stocks} horizonDays={preferences.horizonDays} onSelect={onSelect} />
          <PreferencesCard preferences={preferences} problem={preferencesProblem} kept={preferencesKept} onChange={onPreferences} onOpenSettings={onOpenSettings} />
        </>
      ) : null}
      <MarketOverviewPanel shown={shown} onSelectSymbol={onSelect} />
    </div>
  );
}
