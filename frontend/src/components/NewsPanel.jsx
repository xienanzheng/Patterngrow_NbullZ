import { useState } from 'react';
import { Card } from './Card';
import { formatMoment } from '../utils/format';
import { BUTTON, FOCUS } from '../utils/ui';

const FIRST = 5;

/** `state` is what newsView returned: a status and the headlines, newest first. */
export default function NewsPanel({ symbol, state, onRetry, ...props }) {
  const [all, setAll] = useState(false);
  const { status, items, span } = state;
  return (
    <Card title="News" aside={span ? <span className="text-xs text-zinc-400">{span}</span> : null} aria-busy={status === 'loading'} {...props}>
      <div role="status">
        {status === 'loading' ? <p className="min-h-24 text-sm text-zinc-400">Loading headlines…</p> : null}
        {status === 'empty' ? <p className="text-sm text-zinc-300">No recent headlines for {symbol}.</p> : null}
        {status === 'unavailable' ? <p className="text-sm text-zinc-300">Headlines could not be loaded.</p> : null}
      </div>
      {status === 'unavailable' ? <button type="button" onClick={onRetry} className={`mt-2 ${BUTTON}`}>Try again</button> : null}
      {items.length ? (
        <ul className="-my-2 divide-y divide-zinc-800">
          {(all ? items : items.slice(0, FIRST)).map((item) => {
            const text = (
              <>
                <span className="block text-sm leading-snug text-zinc-100 group-hover:text-amber-300">{item.title}</span>
                <span className="mt-0.5 block text-xs text-zinc-400">
                  <time dateTime={item.publishedAt}>{formatMoment(item.publishedAt)}</time>{item.source ? `, ${item.source}` : ''}
                </span>
              </>
            );
            return (
              <li key={item.key}>
                {item.url
                  ? <a href={item.url} target="_blank" rel="noopener noreferrer" className={`group block py-2 ${FOCUS}`}>{text}</a>
                  : <p className="py-2">{text}</p>}
              </li>
            );
          })}
        </ul>
      ) : null}
      {items.length > FIRST ? (
        <button type="button" aria-expanded={all} onClick={() => setAll((shown) => !shown)} className={`mt-3 w-full ${BUTTON}`}>
          {all ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      ) : null}
    </Card>
  );
}
