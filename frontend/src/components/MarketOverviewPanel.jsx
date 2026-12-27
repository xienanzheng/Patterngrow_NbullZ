import { useEffect, useState } from 'react';
import { Card, RetryButton } from './Card';
import { getMarketOverview } from '../services/marketOverview';
import { formatChange, formatPrice } from '../utils/format';
import { overviewNote } from '../utils/researchText';
import { BUTTON, directionColor, FOCUS } from '../utils/ui';

const HEAD = 'whitespace-nowrap py-2 pl-2 pr-0 text-right font-medium';
const CHANGES = [['1 day', 'return1'], ['5 days', 'return5'], ['20 days', 'return20']];

/** Six funds that stand in for the main markets, loaded each time the panel is `shown`. */
export default function MarketOverviewPanel({ shown = true, onSelectSymbol }) {
  const [overview, setOverview] = useState(null); // stays while it is loaded again
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!shown) return undefined;
    const controller = new AbortController();
    setLoading(true);
    getMarketOverview({ signal: controller.signal })
      .then((answer) => { setOverview(answer); setError(null); })
      .catch((failure) => { if (!controller.signal.aborted) setError(failure.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [shown, tries]);

  const load = () => { if (!loading) setTries((count) => count + 1); };
  const available = overview && overview.status !== 'unavailable';
  return (
    <Card
      title="Markets"
      aria-busy={loading}
      aside={available ? <button type="button" aria-disabled={loading} onClick={load} className={BUTTON}>{loading ? 'Loading…' : 'Refresh'}</button> : null}
    >
      {!overview && loading ? <p className="min-h-64 text-sm text-zinc-400">Loading…</p> : null}
      {!loading && !available ? (
        <>
          <p role="alert" className="text-sm text-zinc-300">The market prices could not be loaded.</p>
          <RetryButton onRetry={load} />
        </>
      ) : null}
      {available ? (
        <>
          {error ? <p role="alert" className="mb-2 text-sm text-amber-200">These could not be refreshed, so they are from before.</p> : null}
          <table className="w-full text-xs">
            <thead className="border-b border-zinc-800 text-zinc-400">
              <tr>
                <th scope="col" className="py-2 pl-0 text-left font-medium">Fund</th>
                <th scope="col" className={HEAD}>Price</th>
                {CHANGES.map(([label]) => <th key={label} scope="col" className={HEAD}>{label}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {overview.rows.map((row) => (
                <tr key={row.symbol}>
                  <th scope="row" className="p-0 text-left font-normal">
                    <button type="button" onClick={() => onSelectSymbol(row.symbol, row.name)} className={`min-h-11 rounded-md py-1 text-left leading-tight ${FOCUS} group`}>
                      <span className="block text-sm font-semibold text-zinc-100 group-hover:text-amber-300">{row.symbol}</span>
                      <span className="block text-zinc-400">{row.name}</span>
                    </button>
                  </th>
                  {row.latestClose == null ? <td colSpan={4} className="py-1 pl-2 pr-0 text-right text-zinc-400">Not available</td> : (
                    <>
                      <td className="py-1 pl-2 pr-0 text-right text-zinc-100">{formatPrice(row.latestClose, row.currency)}</td>
                      {CHANGES.map(([label, key]) => (
                        <td key={label} className={`py-1 pl-2 pr-0 text-right ${directionColor(row[key])}`}>{formatChange(row[key])}</td>
                      ))}
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs leading-relaxed text-zinc-400">{overviewNote(overview.coverage)} These are funds, so gold and oil differ from the price of the metal or a barrel. Changes exclude dividends.</p>
        </>
      ) : null}
    </Card>
  );
}
