import { useEffect, useState } from 'react';
import { getSecondOpinion } from '../services/api';

/**
 * The saved second opinion of `symbol`, asked for only while it is `shown`.
 * `saved` is null after a failure. The last answer stays while a changed `refresh` asks for it again.
 */
export function useSecondOpinion(symbol, { shown, ready, refresh, token }) {
  const [answer, setAnswer] = useState(null); // { symbol, saved }
  useEffect(() => {
    if (!ready || !shown) return undefined;
    const controller = new AbortController();
    getSecondOpinion(symbol, { signal: controller.signal, token })
      .then((saved) => saved, () => null)
      .then((saved) => { if (!controller.signal.aborted) setAnswer({ symbol, saved }); });
    return () => controller.abort();
  }, [ready, shown, symbol, refresh, token]);

  const loaded = shown && answer?.symbol === symbol;
  return { loading: shown && !loaded, loaded, saved: loaded ? answer.saved : null };
}
