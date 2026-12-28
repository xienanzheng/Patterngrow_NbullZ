import { useEffect, useRef, useState } from 'react';
import { Card, RetryButton } from './Card';
import PredictionForm from './PredictionForm';
import RemoveButton from './RemoveButton';
import { getQuote } from '../services/api';
import { callName, failedText } from '../utils/home';
import { olderText, predictionText, recordText, standingText } from '../utils/predictions';
import { BUTTON, FOCUS } from '../utils/ui';

const NONE = [];
const NEWEST = 10; // finished calls that are listed at first
const HEADING = 'mt-4 border-t border-zinc-800 pt-3 text-sm font-medium text-zinc-200';

/**
 * The last prices of stocks that are not on the reader's list, by symbol, asked for each time the page is `shown`. One
 * request at a time spares the provider.
 */
function useOtherPrices(symbols, shown) {
  const [prices, setPrices] = useState({});
  const wanted = symbols.join(' ');
  useEffect(() => {
    if (!shown) return undefined;
    let cancelled = false;
    const load = async () => {
      for (const symbol of wanted.split(' ').filter(Boolean)) {
        const stock = await getQuote(symbol).then(
          ({ quote }) => ({ status: 'ok', price: quote.regularMarketPrice, currency: quote.currency }),
          (err) => ({ status: err.status === 404 ? 'not_found' : 'unavailable' }),
        );
        if (cancelled) return;
        setPrices((prev) => ({ ...prev, [symbol]: stock }));
      }
    };
    load();
    return () => { cancelled = true; };
  }, [wanted, shown]);
  return prices;
}

function Record({ summary }) {
  const { mine, timesfm, alwaysUp, note } = recordText(summary);
  return (
    <>
      <dl className="space-y-2 text-sm">
        {[['You', mine], ['TimesFM on the same calls', timesfm], ['Always guessing up', alwaysUp]].map(([name, text]) => (
          <div key={name} className="flex flex-wrap items-baseline justify-between gap-x-3">
            <dt className="text-zinc-300">{name}</dt>
            <dd className="font-medium text-zinc-100">{text}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs leading-relaxed text-zinc-400">{note} TimesFM is counted where it had a recent forecast when you made the call.</p>
    </>
  );
}

/** `most` is how many are listed before the reader asks for all. `withdrawing` has the IDs of those on their way out. */
function Calls({ title, rows, most = Infinity, stockOf, onSelect, onWithdraw, withdrawing }) {
  const [all, setAll] = useState(false);
  const listRef = useRef(null);
  // The button goes away when it is pressed, and the focus with it: it goes on to the first call that was not listed.
  useEffect(() => {
    if (all) listRef.current.children[most].querySelector('button').focus();
  }, [all, most]);
  if (!rows.length) return null;
  return (
    <>
      <h3 className={HEADING}>{title}</h3>
      <ul ref={listRef} className="divide-y divide-zinc-800 text-sm">
        {(all ? rows : rows.slice(0, most)).map((row) => {
          const stock = stockOf(row.symbol);
          const busy = withdrawing?.includes(row.id);
          return (
            <li key={row.id} className="flex items-start justify-between gap-3 py-1">
              <div className="min-w-0 pb-1">
                <div className="flex flex-wrap items-center gap-x-2">
                  <button type="button" onClick={() => onSelect(row.symbol)} className={`-ml-1 min-h-10 min-w-10 rounded-md px-1 text-left font-semibold text-zinc-100 hover:text-amber-300 ${FOCUS}`}>{row.symbol}</button>
                  <span className="text-zinc-200">{predictionText({ ...row, currency: stock?.currency })}</span>
                </div>
                <p className="text-xs leading-relaxed text-zinc-300">{standingText(row, stock)}</p>
                {row.note ? <p className="break-words text-xs leading-relaxed text-zinc-400">Note: {row.note}</p> : null}
              </div>
              {onWithdraw ? (
                <span className="shrink-0">
                  <RemoveButton
                    name={`your ${callName(row.horizonDays)} on ${row.symbol}`}
                    action={busy ? 'Withdrawing…' : 'Withdraw'}
                    busy={busy}
                    onRemove={() => onWithdraw(row.id)}
                  />
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {!all && rows.length > most ? <button type="button" onClick={() => setAll(true)} className={`mt-2 ${BUTTON}`}>Show all</button> : null}
    </>
  );
}

/**
 * The reader's own calls. `predictions` is what usePredictions gives, `stocks` what useAccountData gives for
 * /api/home/stocks, and `shown` whether the page is open now.
 */
export default function PredictionsCard({ shown, predictions, stocks, horizonDays, onSelect }) {
  const { rows, summary, older, notSetUp, error, reload, withdraw, withdrawing } = predictions;
  const isOpen = ({ status }) => ['open', 'waiting'].includes(status);
  const open = rows?.filter(isOpen) ?? NONE;

  const listed = stocks.data?.rows;
  const others = listed ? open.map(({ symbol }) => symbol).filter((symbol) => !listed.some((stock) => stock.symbol === symbol)) : NONE;
  const otherPrices = useOtherPrices([...new Set(others)], shown);
  const stockOf = (symbol) => listed?.find((stock) => stock.symbol === symbol) ?? otherPrices[symbol]
    ?? (!listed && stocks.error ? { status: 'unavailable' } : undefined);

  return (
    <Card title="Your predictions">
      {error ? (
        <div className="mb-3">
          <p role="alert" className="text-sm text-zinc-300">{failedText('Your calls', rows)} {error}</p>
          <RetryButton onRetry={reload} />
        </div>
      ) : null}
      {notSetUp ? <PredictionForm predictions={predictions} /> : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2">
          <div>
            {!rows && !error ? <p className="text-sm text-zinc-400">Loading…</p> : null}
            {rows?.length ? <Record summary={summary} /> : null}
            {rows && !rows.length ? (
              <p className="text-sm text-zinc-300">No calls yet. Say whether a stock goes up or down. Each call is marked when it is due, and your record is kept here.</p>
            ) : null}
          </div>
          <div>
            <h3 className="mb-2 text-sm font-medium text-zinc-200">New call</h3>
            <PredictionForm horizonDays={horizonDays} predictions={predictions} />
          </div>
        </div>
      )}
      <Calls title="Open calls" rows={open} stockOf={stockOf} onSelect={onSelect} onWithdraw={withdraw} withdrawing={withdrawing} />
      <Calls title="Marked and withdrawn" rows={rows?.filter((row) => !isOpen(row)) ?? NONE} most={NEWEST} stockOf={stockOf} onSelect={onSelect} />
      {older > 0 ? <p className="mt-3 text-xs leading-relaxed text-zinc-400">{olderText(older)}</p> : null}
    </Card>
  );
}
