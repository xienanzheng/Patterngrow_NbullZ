import { useEffect, useMemo, useState } from 'react';
import { addRecent, loadRecents, saveRecents } from '../utils/symbolSearch';

/** The stocks opened before, newest first. `loadedSymbol` joins them once its prices have arrived. */
export function useRecents(loadedSymbol, loadedName) {
  const [recents, setRecents] = useState(loadRecents);
  useEffect(() => {
    if (!loadedSymbol) return;
    setRecents((list) => {
      const next = addRecent(list, { symbol: loadedSymbol, name: loadedName });
      if (next !== list) saveRecents(next);
      return next;
    });
  }, [loadedSymbol, loadedName]);
  return useMemo(() => ({
    nameOf: (symbol) => recents.find((item) => item.symbol === symbol)?.name ?? null,
    without: (symbol) => recents.filter((item) => item.symbol !== symbol),
  }), [recents]);
}
