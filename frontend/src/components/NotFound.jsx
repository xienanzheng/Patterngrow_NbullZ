import { useEffect, useState } from 'react';
import { searchSymbols } from '../services/api';
import { FOCUS } from '../utils/ui';

/** Shown in place of the figures when a ticker does not exist, with the closest matches to choose from. */
export default function NotFound({ symbol, message, onSelect }) {
  const [matches, setMatches] = useState(null); // null while they load
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setMatches(null);
    setFailed(false);
    searchSymbols(symbol, { signal: controller.signal })
      .then((answer) => setMatches(answer?.results ?? []))
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [symbol]);

  return (
    <section aria-labelledby="not-found-title" className="rounded-lg border border-zinc-700 bg-zinc-900/60 p-5">
      <h1 id="not-found-title" role="alert" className="text-lg font-semibold text-zinc-100">{message}</h1>
      {matches?.length ? (
        <>
          <p className="mt-3 text-sm text-zinc-300">Did you mean one of these?</p>
          <ul className="mt-2 max-w-xl divide-y divide-zinc-800 rounded-md border border-zinc-800">
            {matches.map((item) => (
              <li key={item.symbol}>
                <button
                  type="button"
                  onClick={() => onSelect(item.symbol, item.name)}
                  className={`flex min-h-11 w-full items-center gap-3 px-3 text-left text-sm hover:bg-zinc-800 ${FOCUS}`}
                >
                  <span className="w-20 shrink-0 font-semibold text-zinc-100">{item.symbol}</span>
                  <span className="min-w-0 flex-1 truncate text-zinc-300">{item.name}</span>
                  <span className="shrink-0 text-xs text-zinc-400">{[item.type, item.exchange].filter(Boolean).join(', ')}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {matches?.length === 0 ? <p className="mt-3 text-sm text-zinc-300">No similar ticker was found. Search by company name at the top of the page.</p> : null}
      {failed ? <p className="mt-3 text-sm text-zinc-300">Similar tickers could not be looked up, because search is not working right now.</p> : null}
    </section>
  );
}
