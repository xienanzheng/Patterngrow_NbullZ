import { useEffect, useState } from 'react';
import { getSecondOpinion } from '../services/api';
import { loadSecondOpinionShown, saveSecondOpinionShown } from '../utils/secondOpinion';

/**
 * Whether the second opinion is shown, and the saved one of `symbol`, asked for only while it is.
 * `saved` is null after a failure. The last answer stays while a changed `refresh` asks for it again.
 */
export function useSecondOpinion(symbol, { ready, refresh, token }) {
  const [shown, setShown] = useState(loadSecondOpinionShown);
  const [answer, setAnswer] = useState(null); // { symbol, saved }
  useEffect(() => {
    if (!ready || !shown) return undefined;
    const controller = new AbortController();
    getSecondOpinion(symbol, { signal: controller.signal, token })
      .then((saved) => saved, () => null)
      .then((saved) => { if (!controller.signal.aborted) setAnswer({ symbol, saved }); });
    return () => controller.abort();
  }, [ready, shown, symbol, refresh, token]);

  const toggle = () => {
    saveSecondOpinionShown(!shown);
    setShown(!shown);
  };
  const loaded = shown && answer?.symbol === symbol;
  return { shown, toggle, loading: shown && !loaded, loaded, saved: loaded ? answer.saved : null };
}
