import { useEffect, useState } from 'react';
import { Card, Figure, RetryButton } from './Card';
import { useAccountData } from '../hooks/useAccountData';
import { useOneRequest } from '../hooks/useOneRequest';
import { getHoldings } from '../services/api';
import { formatGain, formatNumber, formatPrice } from '../utils/format';
import { failedText, holdingsView } from '../utils/home';
import { BUTTON, directionColor, FOCUS, LINK, WIDE } from '../utils/ui';

const HEAD = 'py-2 pl-2 text-right font-medium sm:pl-4';
const CELL = 'pb-2 pl-2 pt-3.5 text-right align-top whitespace-nowrap sm:pl-4 sm:pt-2.5';
const FROM_SM = 'hidden sm:table-cell';
const NOT_LOADED = { rows: [], notes: [] };
const KEEP_MS = 15_000; // /api/positions takes ten requests a minute, and going back and forth reads it each time

/** `onAdd` puts the stock on the watchlist, and is null when it is there or cannot be. `problem` says why it did not work. */
function Row({ row, adding, problem, onAdd, onSelect }) {
  const { symbol, name, quantity, value, gain, currency } = row;
  const gained = <span className={`font-medium ${directionColor(gain)}`}>{formatGain(gain, currency)}</span>;
  const add = (event) => {
    if (adding) return;
    // The button goes away when it has worked, and the focus with it: it goes on to the stock.
    event.currentTarget.closest('tr').querySelector('button').focus({ preventScroll: true });
    onAdd();
  };
  return (
    <>
      <tr>
        <th scope="row" className="py-1 text-left align-top font-normal">
          {symbol ? (
            <button
              type="button"
              onClick={() => onSelect(symbol)}
              className={`min-h-10 rounded-md ${symbol.length > 8 ? 'max-w-28 break-all sm:max-w-none' : 'whitespace-nowrap'} px-1 text-left font-semibold hover:text-amber-300 sm:min-h-8 ${FOCUS}`}
            >
              {symbol}
            </button>
          ) : <span className="block px-1 pb-1 pt-2.5 font-semibold [overflow-wrap:anywhere] sm:pt-1.5">{name ?? 'Name not given'}</span>}
          <span className="block px-1 text-xs text-zinc-400 sm:hidden">Shares: {formatNumber(quantity, 9)}</span>
        </th>
        <td className={`${CELL} ${FROM_SM}`}>{formatNumber(quantity, 9)}</td>
        <td className={CELL}>
          {formatPrice(value, currency)}
          <span className="block sm:hidden">{gained}</span>
        </td>
        <td className={`${CELL} ${FROM_SM}`}>{gained}</td>
        <td className="py-1 pl-2 text-right align-top sm:pl-4">
          {onAdd ? (
            <button
              type="button"
              aria-label={`Add to list: ${symbol}`}
              aria-disabled={adding}
              onClick={add}
              className={`min-h-10 min-w-14 rounded-md px-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white aria-disabled:cursor-not-allowed aria-disabled:opacity-50 sm:min-h-8 sm:whitespace-nowrap ${FOCUS}`}
            >
              Add to list
            </button>
          ) : null}
        </td>
      </tr>
      {onAdd && problem ? <tr className="!border-t-0"><td colSpan={5} className="px-1 pb-2 text-sm text-amber-200">{problem}</td></tr> : null}
    </>
  );
}

/** What the reader holds at the connected brokers, or as typed on the Portfolio tab. `onInUse` is told true when there is something. */
export default function HoldingsCard({ shown, accessToken, watchlist, onInUse, onSelect, onOpenTab }) {
  const { data, error, loading, reload } = useAccountData(getHoldings, accessToken, shown, null, KEEP_MS);
  const refreshing = loading && Boolean(data || error);
  const [adding, run] = useOneRequest();
  // The last press of Add to list, as { symbol, message }. It is dropped when the reader opens another section, when the
  // watchlist changes, here or elsewhere, which begins by clearing its message, and when the holdings were loaded again.
  const [added, setAdded] = useState(null);
  if (added && (!shown || added.message !== watchlist.message)) setAdded(null);
  useEffect(() => { setAdded(null); }, [data]);
  const add = (symbol) => run(async () => setAdded({ symbol, message: await watchlist.add(symbol) }));
  const canAdd = (symbol) => symbol && watchlist.rows && !watchlist.has(symbol);

  const { source, total, currency, rows, notes, typedNote } = data ? holdingsView(data) : NOT_LOADED;
  const hasRows = rows.length > 0;
  useEffect(() => { if (hasRows) onInUse(true); }, [hasRows, onInUse]);
  const tab = { broker: 'trading', typed: 'portfolio' }[source];
  const hasProblem = Boolean(data?.failure || data?.broker?.problems.length);
  const practice = rows.filter(({ isPaper }) => isPaper);
  const show = (row, index) => (
    // Two rows can have the same ticker, or none.
    <Row
      key={index}
      row={row}
      adding={adding}
      problem={added?.symbol === row.symbol ? added.message : null}
      onAdd={canAdd(row.symbol) ? () => add(row.symbol) : null}
      onSelect={onSelect}
    />
  );
  return (
    <Card title="Your holdings" aside={tab ? <button type="button" onClick={() => onOpenTab(tab)} className={BUTTON}>Open {tab}</button> : null}>
      {!data && !error ? <p className="min-h-20 text-sm text-zinc-400">Loading…</p> : null}
      <p role="status" className={refreshing ? 'mb-3 text-sm text-zinc-400' : 'sr-only'}>{refreshing ? 'Refreshing…' : ''}</p>
      {error ? (
        <div className="mb-3">
          <p role="alert" className="text-sm text-zinc-300">{failedText('Your holdings', data)} {error}</p>
          <RetryButton onRetry={reload} />
        </div>
      ) : null}
      {source === 'none' ? (
        <p className="text-sm text-zinc-300">
          <button type="button" onClick={() => onOpenTab('trading')} className={`-my-3 ${LINK}`}>Connect a broker</button>
          {' or '}
          <button type="button" onClick={() => onOpenTab('portfolio')} className={`-my-3 ${LINK}`}>type in what you hold</button>
          {' to see it here.'}
        </p>
      ) : null}
      {rows.length ? <dl><Figure label="Total of the US dollar holdings" value={formatPrice(total, currency)} /></dl> : null}
      {notes.length ? (
        <div role={hasProblem ? 'alert' : undefined} className="mt-2 space-y-1 text-sm text-zinc-300">
          {notes.map((note) => <p key={note}>{note}</p>)}
        </div>
      ) : null}
      {hasProblem && !error ? <RetryButton onRetry={reload} /> : null}
      {source === 'broker' && !rows.length && !notes.length ? <p className="text-sm text-zinc-300">Your connected accounts hold nothing right now.</p> : null}
      {typedNote ? <p className="mt-2 text-sm text-zinc-300">{typedNote} <button type="button" onClick={() => onOpenTab('portfolio')} className={`-my-3 ${LINK}`}>Open portfolio</button></p> : null}
      {rows.length ? (
        <div className={`mt-2 ${WIDE}`}>
          <table className="w-full text-sm text-zinc-100">
            <thead className="border-b border-zinc-800 text-xs text-zinc-400">
              <tr>
                <th scope="col" className="px-1 py-2 text-left font-medium">Name</th>
                <th scope="col" className={`${HEAD} ${FROM_SM}`}>Shares</th>
                <th scope="col" className={HEAD}>Value<span className="sm:hidden"> and gain</span></th>
                <th scope="col" className={`${HEAD} ${FROM_SM}`}>Gain</th>
                <th scope="col"><span className="sr-only">Watchlist</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">{rows.filter(({ isPaper }) => !isPaper).map(show)}</tbody>
            {practice.length ? (
              <tbody className="divide-y divide-zinc-800">
                <tr><th scope="rowgroup" colSpan={5} className="px-1 pb-2 pt-5 text-left font-semibold">Practice money</th></tr>
                {practice.map(show)}
              </tbody>
            ) : null}
          </table>
        </div>
      ) : null}
    </Card>
  );
}
