import { useState } from 'react';
import { Card, RetryButton } from './Card';
import RemoveButton from './RemoveButton';
import { useAccountData } from '../hooks/useAccountData';
import { checkSymbol, createAlert, deleteAlert, getAlerts, markAlertEventsSeen } from '../services/api';
import { ALERT_RULES, eventText, readAlert, ruleOf, ruleText } from '../utils/alerts';
import { formatMoment } from '../utils/format';
import { BUTTON, FIELD, PRIMARY } from '../utils/ui';

const LABEL = 'block text-xs text-zinc-400';

export default function AlertsPanel({ accessToken, defaultSymbol }) {
  const { data, error, reload } = useAccountData(getAlerts, accessToken);
  const [typed, setTyped] = useState(null); // null follows the stock on the chart
  const [ruleType, setRuleType] = useState(ALERT_RULES[0].value);
  const [threshold, setThreshold] = useState('');
  const [message, setMessage] = useState('');
  const [adding, setAdding] = useState(false);
  const symbol = typed ?? defaultSymbol ?? '';

  const change = async (work, done) => {
    setMessage('');
    try {
      await work();
      setMessage(done);
    } catch (err) {
      setMessage(err.message);
    }
    await reload();
  };

  const add = async (event) => {
    event.preventDefault();
    if (adding) return;
    const { alert, problem } = readAlert({ symbol, ruleType, threshold });
    if (problem) {
      setMessage(problem);
      return;
    }
    setAdding(true);
    await change(async () => {
      await checkSymbol(alert.symbol);
      await createAlert(alert, accessToken);
      setThreshold('');
    }, `Added an alert for ${alert.symbol}.`);
    setAdding(false);
  };

  if (!accessToken) return <Card title="Alerts"><p className="text-sm text-zinc-300">Sign in to set alerts.</p></Card>;

  const waiting = error ? (
    <>
      <p role="alert" className="text-sm text-zinc-300">The alerts could not be loaded. {error}</p>
      <RetryButton onRetry={reload} />
    </>
  ) : <p className="min-h-12 text-sm text-zinc-400">Loading…</p>;
  const { alerts = [], events = [] } = data ?? {};
  const unseen = events.filter((event) => !event.seen).length;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start">
      <Card title="New alert" className="lg:col-start-2 lg:row-start-1">
        <form onSubmit={add} className="space-y-3">
          <label className={LABEL}>
            Ticker
            <input type="text" autoComplete="off" spellCheck="false" value={symbol} onChange={(event) => setTyped(event.target.value.toUpperCase())} className={`mt-1 ${FIELD}`} />
          </label>
          <label className={LABEL}>
            Tell me when
            <select value={ruleType} onChange={(event) => setRuleType(event.target.value)} className={`mt-1 ${FIELD}`}>
              {ALERT_RULES.map((rule) => <option key={rule.value} value={rule.value}>{rule.label}{rule.needsPrice ? '…' : ''}</option>)}
            </select>
          </label>
          {ruleOf(ruleType).needsPrice ? (
            <label className={LABEL}>
              Price, in the currency shown on the chart
              <input type="number" inputMode="decimal" min="0" step="any" value={threshold} onChange={(event) => setThreshold(event.target.value)} className={`mt-1 ${FIELD}`} />
            </label>
          ) : null}
          <button type="submit" aria-disabled={adding} className={`w-full ${PRIMARY}`}>{adding ? 'Adding…' : 'Add alert'}</button>
        </form>
        <p role="status" className="mt-3 text-sm text-zinc-200">{message}</p>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">Alerts are checked once each weekday, after the US market closes. One goes off when its condition starts, not again while it lasts.</p>
      </Card>

      <div className="min-w-0 space-y-4 lg:col-start-1 lg:row-start-1">
        <Card
          title="Alerts that went off"
          aside={unseen ? <button type="button" onClick={() => change(() => markAlertEventsSeen(accessToken), 'Marked all as read.')} className={BUTTON}>Mark all as read</button> : null}
        >
          {data && error ? <p role="alert" className="mb-3 text-sm text-amber-200">The alerts could not be refreshed, so these are the ones from before. {error}</p> : null}
          {!data ? waiting : events.length ? (
            <ul className="divide-y divide-zinc-800 text-sm">
              {events.map((event) => (
                <li key={event.id} className="py-2">
                  <p className={event.seen ? 'text-zinc-300' : 'font-medium text-zinc-50'}>{eventText(event.message)}</p>
                  <p className="mt-0.5 text-xs text-zinc-400">{event.seen ? '' : <span className="font-medium text-amber-200">New, </span>}{formatMoment(event.triggered_at)}</p>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-zinc-300">No alert has gone off yet.</p>}
        </Card>

        {data ? (
          <Card title="Your alerts">
            {alerts.length ? (
              <ul className="divide-y divide-zinc-800 text-sm">
                {alerts.map((alert) => (
                  <li key={alert.id} className="flex items-center justify-between gap-3 py-1">
                    <span className="min-w-0 py-1">
                      <span className="font-semibold text-zinc-100">{alert.symbol}</span> <span className="text-zinc-300">{ruleText(alert)}</span>
                      {alert.last_triggered_at ? <span className="block text-xs text-zinc-400">Last went off {formatMoment(alert.last_triggered_at)}</span> : null}
                    </span>
                    <RemoveButton name={`${alert.symbol}: ${ruleText(alert)}`} onRemove={() => change(() => deleteAlert(alert.id, accessToken), `Removed the alert for ${alert.symbol}.`)} />
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-zinc-300">You have no alerts.</p>}
          </Card>
        ) : null}
      </div>
    </div>
  );
}
