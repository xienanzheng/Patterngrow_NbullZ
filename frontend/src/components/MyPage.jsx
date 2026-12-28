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
import { attentionList, failedText, isInUse, uncheckedText } from '../utils/home';
import { BUTTON, FOCUS } from '../utils/ui';

const NONE = [];

function periodText({ since, missing }) {
  if (since) return `Your last visit was ${formatMoment(since)}.`;
  return `${missing.includes('visit') ? 'The time of your last visit could not be loaded' : 'This is your first visit'}, so this covers the last 7 days.`;
}

function SinceLastVisit({ home, onOpenTab }) {
  const { data, error, reload } = home;
  const lost = data?.missing.includes('alerts');
  return (
    <Card title="Since your last visit" aside={data?.alerts.length ? <button type="button" onClick={() => onOpenTab('alerts')} className={BUTTON}>Open alerts</button> : null}>
      {!data && !error ? <p className="text-sm text-zinc-400">Loading…</p> : null}
      {error || lost ? (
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

/**
 * The first page after signing in. Every card has its own request, so a slow or failed one does not hold up the others.
 * It stays in place behind another section: `shown` is whether it is open now, and each opening loads it again.
 * `predictions` is what usePredictions gives. `preferencesProblem` says why the account does not keep the preferences,
 * and `preferencesKept` is true once it is known to.
 */
export default function MyPage({
  shown, accessToken, watchlist, predictions, preferences, preferencesProblem, preferencesKept, onPreferences, onOpenSettings, onSelect, onOpenTab,
}) {
  const home = useAccountData(getHome, accessToken, shown);
  const stocks = useAccountData(getHomeStocks, accessToken, shown);
  const { reload: reloadCalls } = predictions;

  // One visit for each opening, when /api/home has answered for it. Loading again with a renewed token, about once an
  // hour, is no new visit.
  const opening = useRef({ before: null, marked: false }); // `before` is the answer that was there already
  useEffect(() => {
    if (!shown) {
      opening.current = { before: home.data, marked: false };
      return;
    }
    const { before, marked } = opening.current;
    if (marked || home.data === before || home.data.missing.includes('alerts')) return;
    opening.current.marked = true;
    markHomeSeen(accessToken).catch(() => {}); // the next visit then starts from an older one, which hides nothing
  }, [shown, home.data, accessToken]);

  // The dashboard has loaded the calls already. Coming back reads them again.
  const wasHidden = useRef(false);
  useEffect(() => {
    if (shown && wasHidden.current) reloadCalls();
    wasHidden.current = !shown;
  }, [shown, reloadCalls]);

  const add = async (symbol) => {
    const message = await watchlist.add(symbol);
    stocks.reload();
    home.reload();
    return message;
  };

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
        onAdd={add}
        onSelect={onSelect}
        onOpenTab={onOpenTab}
      />
      <HoldingsCard shown={shown} accessToken={accessToken} watchlist={watchlist} onAdd={add} onSelect={onSelect} onOpenTab={onOpenTab} />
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
