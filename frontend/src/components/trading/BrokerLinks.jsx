import { useEffect, useState } from 'react';
import { Card } from '../Card';
import { searchSymbols } from '../../services/api';
import { brokerLinks, orderText } from '../../utils/brokerLinks';
import { normalizeTicker } from '../../utils/dashboardState';
import { readOrder } from '../../utils/trading';
import { BUTTON, LINK } from '../../utils/ui';

const TYPING_MS = 400;

/** The company behind a ticker, or null while nobody knows. */
function useCompanyName(symbol) {
  const [found, setFound] = useState(null); // { symbol, name }
  useEffect(() => {
    if (!brokerLinks(symbol, null).length) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const { results } = await searchSymbols(symbol, { signal: controller.signal });
        setFound(results.find((one) => one.symbol === symbol) ?? null);
      } catch {
        // The links work without a name.
      }
    }, TYPING_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [symbol]);
  return found?.symbol === symbol ? found.name : null;
}

/** For everybody, with or without a connection: the stock at the reader's own broker, and the order in the form to copy. */
export default function BrokerLinks({ form }) {
  const [message, setMessage] = useState('');
  const symbol = normalizeTicker(form.symbol);
  const links = brokerLinks(symbol, useCompanyName(symbol));

  const copy = async (ticker) => {
    const { order, problem } = readOrder(form);
    if (problem) {
      setMessage(`Fill in the order above first. ${problem}`);
      return;
    }
    const text = orderText(order, ticker);
    try {
      await navigator.clipboard.writeText(text);
      setMessage(`Copied: ${text}`);
    } catch {
      setMessage(`This browser does not let the page copy. Select this and copy it yourself: ${text}`);
    }
  };

  return (
    <Card id="own-app" title="Use your own app">
      <p className="text-sm text-zinc-300">Open the stock at the broker you use, and order there. Fill in the order above to copy it as text first.</p>
      {links.length ? (
        <ul className="mt-3 grid gap-x-8 md:grid-cols-2">
          {links.map(({ broker, url, ticker }) => (
            <li key={broker} className="flex items-center justify-between gap-3 border-t border-zinc-800 py-2">
              <span className="min-w-0 text-sm">
                <a href={url} target="_blank" rel="noopener noreferrer" className={LINK}>{ticker} at {broker}</a>
                <span className="block truncate text-xs text-zinc-400">{new URL(url).hostname}</span>
              </span>
              <button type="button" aria-label={`Copy order text for ${broker}`} onClick={() => copy(ticker)} className={`shrink-0 ${BUTTON}`}>Copy order text</button>
            </li>
          ))}
          <li className="flex items-center justify-between gap-3 border-t border-zinc-800 py-2">
            <span className="min-w-0 text-sm text-zinc-200">
              Webull, Interactive Brokers and others
              <span className="block text-xs text-zinc-400">No link, only the order as text</span>
            </span>
            <button type="button" aria-label="Copy order text for another broker" onClick={() => copy(symbol.replace('-', '.'))} className={`shrink-0 ${BUTTON}`}>Copy order text</button>
          </li>
        </ul>
      ) : <p className="mt-3 text-sm text-zinc-300">{symbol ? `There are no links for ${symbol}. They are for US stocks and funds, not for warrants, rights or units.` : 'Enter a ticker above to see the links.'}</p>}
      <p role="status" className={message ? 'mt-3 select-text break-words text-sm text-zinc-100' : 'sr-only'}>{message}</p>
      <p className="mt-3 text-xs leading-relaxed text-zinc-400">The links open in a new tab and fill in nothing. This site does not know what happens there: it neither sees nor sends an order that you place in another app.</p>
    </Card>
  );
}
