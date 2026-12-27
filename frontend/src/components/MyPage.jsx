import { useEffect, useRef } from 'react';
import { Card, RetryButton } from './Card';
import MarketOverviewPanel from './MarketOverviewPanel';
import MyStocks from './MyStocks';
import PredictionsCard from './PredictionsCard';
import PreferencesCard from './PreferencesCard';
import { useAccountData } from '../hooks/useAccountData';
import { getHome, getHomeStocks, markHomeSeen } from '../services/api';
import { eventText } from '../utils/alerts';
import { formatMoment } from '../utils/format';
import { attentionList, isNewAccount } from '../utils/home';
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
          <p role="alert" className="text-sm text-zinc-300">Your alerts could not be {data && !lost ? 'refreshed' : 'loaded'}. {error}</p>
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

/** `lost` names what could not be loaded, so that an empty list is not taken for good news. */
function LookFirst({ lines, loading, lost, onRetry, onSelect }) {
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
      {lost ? (
        <div className={lines.length ? 'mt-3' : ''}>
          <p role="alert" className="text-sm text-zinc-300">Could not be checked: {lost}.</p>
          <RetryButton onRetry={onRetry} />
        </div>
      ) : null}
      {!lines.length && !loading && !lost ? (
        <p className="text-sm text-zinc-300">Nothing right now. Alerts that went off, calls that end within three trading days and unusually large moves show up here.</p>
      ) : null}
    </Card>
  );
}

/**
 * The first page after signing in. Every card has its own request, so a slow or failed one does not hold up the others.
 * `predictions` is what usePredictions gives, and `preferencesProblem` why the account does not keep the preferences.
 */
export default function MyPage({
  accessToken, watchlist, predictions, preferences, preferencesProblem, onPreferences, onOpenSettings, onSelect, onOpenTab,
}) {
  const home = useAccountData(getHome, accessToken);
  const stocks = useAccountData(getHomeStocks, accessToken);

  // Once for each time the page is opened. Loading again with a renewed token, about once an hour, is no new visit.
  const markedSeen = useRef(false);
  useEffect(() => {
    if (!home.data || markedSeen.current) return;
    markedSeen.current = true;
    markHomeSeen(accessToken).catch(() => {}); // the next visit then starts from an older one, which hides nothing
  }, [home.data, accessToken]);

  const add = async (symbol) => {
    await watchlist.add(symbol);
    stocks.reload();
    home.reload();
  };

  const rows = stocks.data?.rows ?? NONE;
  const lines = attentionList({
    stocks: rows,
    alerts: home.data?.alerts ?? NONE,
    predictions: predictions.rows ?? NONE,
    today: new Date().toLocaleDateString('sv-SE'), // the reader's own day, written YYYY-MM-DD
  });
  const lost = [
    home.error || home.data?.missing.includes('alerts') ? 'alerts' : null,
    predictions.error ? 'your calls' : null,
    stocks.error ? 'prices' : rows.some((row) => row.status === 'unavailable') ? 'some prices' : null,
  ].filter(Boolean).join(', ');
  const calls = { data: predictions.rows && predictions, error: predictions.error, reload: predictions.reload };
  const parts = [home, calls, stocks];
  const isNew = isNewAccount({ home: home.data, stocks: stocks.data, predictions: calls.data });

  return (
    <div className="space-y-4">
      {isNew ? null : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2 lg:items-start">
          <SinceLastVisit home={home} onOpenTab={onOpenTab} />
          <LookFirst
            lines={lines}
            loading={parts.some(({ data, error }) => !data && !error)}
            lost={lost}
            onRetry={() => parts.forEach((part) => part.reload())}
            onSelect={onSelect}
          />
        </div>
      )}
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
      {/* The card for holdings goes here. */}
      {isNew ? null : (
        <>
          <PredictionsCard predictions={predictions} stocks={stocks} horizonDays={preferences.horizonDays} onSelect={onSelect} />
          <PreferencesCard preferences={preferences} problem={preferencesProblem} onChange={onPreferences} onOpenSettings={onOpenSettings} />
        </>
      )}
      <MarketOverviewPanel onSelectSymbol={onSelect} />
    </div>
  );
}
