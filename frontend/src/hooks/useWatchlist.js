import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { addWatchlistSymbol, getWatchlist, getWatchlistQuotes, removeWatchlistSymbol, scanWatchlist } from '../services/api';
import { normalizeTicker } from '../utils/dashboardState';
import { DEFAULT_SORT, mergeWatchlist, nextSort, sortWatchlist } from '../utils/watchlist';

/**
 * The reader's watchlist, shared by the dashboard and the Watchlist tab, so both show the same prices,
 * scores and order. `rows` is null until the list has arrived; `error` says why it could not be loaded.
 */
export function useWatchlist(accessToken) {
  const signedIn = Boolean(accessToken);
  // The token is renewed about once an hour. That must not reload the list.
  const tokenRef = useRef(accessToken);
  useEffect(() => {
    tokenRef.current = accessToken;
  }, [accessToken]);

  const [saved, setSaved] = useState(null);
  const [error, setError] = useState(null);
  const [quotes, setQuotes] = useState(null);
  const [scan, setScan] = useState(null);
  const [sort, setSort] = useState(DEFAULT_SORT);
  const [refreshing, setRefreshing] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [message, setMessage] = useState('');
  const [finding, setFinding] = useState(null); // the row whose ticker does not exist and is being looked up
  const lastLoad = useRef(0);

  const load = useCallback(async () => {
    lastLoad.current += 1;
    const thisLoad = lastLoad.current;
    const isCurrent = () => thisLoad === lastLoad.current;
    await Promise.all([
      getWatchlist(tokenRef.current).then(
        (answer) => { if (isCurrent()) { setSaved(answer?.rows ?? []); setError(null); } },
        (err) => { if (isCurrent()) setError(err.message); },
      ),
      getWatchlistQuotes(tokenRef.current).then(
        (answer) => { if (isCurrent()) setQuotes(answer); },
        () => { if (isCurrent()) setQuotes({ failed: true }); },
      ),
    ]);
  }, []);

  useEffect(() => {
    if (signedIn) load();
    return () => { lastLoad.current += 1; };
  }, [signedIn, load]);

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  // Runs one change and says how it went. The list is read again even after a failure, because half of it may be done.
  const change = async (work, done) => {
    setMessage('');
    let result = done;
    try {
      await work(tokenRef.current);
    } catch (err) {
      result = err.message;
    }
    await load();
    setMessage(result);
  };

  const has = (symbol) => Boolean(saved?.some((row) => row.symbol === normalizeTicker(symbol)));

  const add = (symbol) => change((token) => addWatchlistSymbol(normalizeTicker(symbol), token), `Added ${normalizeTicker(symbol)}.`);

  const remove = (row) => change((token) => removeWatchlistSymbol(row.id, token), `Removed ${row.symbol}.`);

  /** Puts `symbol` in the place of a row whose ticker does not exist. */
  const replace = (row, symbol) => {
    if (normalizeTicker(symbol) === row.symbol) {
      setMessage(`${row.symbol} was not found. Type a company name to find its ticker.`);
      return undefined;
    }
    setFinding(null);
    return change(async (token) => {
      if (!has(symbol)) await addWatchlistSymbol(normalizeTicker(symbol), token);
      await removeWatchlistSymbol(row.id, token);
    }, `${normalizeTicker(symbol)} took the place of ${row.symbol}.`);
  };

  const compareScores = async () => {
    if (comparing) return;
    setComparing(true);
    setMessage('');
    try {
      setScan(await scanWatchlist(tokenRef.current));
      setSort({ key: 'score', descending: true });
    } catch (err) {
      setMessage(err.message);
    } finally {
      setComparing(false);
    }
  };

  const rows = useMemo(
    () => (saved ? sortWatchlist(mergeWatchlist({ saved, quotes, scan }), sort) : null),
    [saved, quotes, scan, sort],
  );

  return {
    signedIn, rows, error, quotes, scan, sort, refreshing, comparing, message, finding,
    has, refresh, add, remove, replace, compareScores, setFinding,
    sortBy: (key) => setSort((current) => nextSort(current, key)),
  };
}
