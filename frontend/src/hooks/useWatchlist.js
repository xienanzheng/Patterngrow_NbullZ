import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { addWatchlistSymbol, getWatchlist, getWatchlistQuotes, removeWatchlistSymbol, scanWatchlist } from '../services/api';
import { normalizeTicker } from '../utils/dashboardState';
import { DEFAULT_SORT, mergeWatchlist, nextSort, sortWatchlist } from '../utils/watchlist';

/**
 * The reader's watchlist, shared by the dashboard and the Watchlist tab, so both show the same prices,
 * scores and order. `rows` is null until the list has arrived; `error` says why it could not be loaded.
 * The prices are only asked for while `pricesShown`. `unread` goes up with every change after which the list did not arrive:
 * the change can be saved although `rows` does not show it.
 */
export function useWatchlist(accessToken, pricesShown) {
  const signedIn = Boolean(accessToken);
  // The token is renewed about once an hour. That must not reload the list.
  const tokenRef = useRef(accessToken);
  useEffect(() => {
    tokenRef.current = accessToken;
  }, [accessToken]);

  const [saved, setSaved] = useState(null);
  const [error, setError] = useState(null);
  const [unread, setUnread] = useState(0);
  const [round, setRound] = useState(1); // goes up when the prices have to be asked for again
  const [priced, setPriced] = useState({ round: 0, quotes: null }); // the last answer and its round
  const { quotes } = priced;
  const pricing = priced.round !== round;
  const refreshing = pricing && quotes != null;
  const [scan, setScan] = useState(null);
  const [sort, setSort] = useState(DEFAULT_SORT);
  const [comparing, setComparing] = useState(false);
  const [message, setMessage] = useState('');
  const [finding, setFinding] = useState(null); // the row whose ticker does not exist and is being looked up
  const lastLoad = useRef(0);

  /** Reads the list, and gives whether `rows` now has this answer. */
  const load = useCallback(async () => {
    lastLoad.current += 1;
    const thisLoad = lastLoad.current;
    const isCurrent = () => thisLoad === lastLoad.current;
    try {
      const answer = await getWatchlist(tokenRef.current);
      if (!isCurrent()) return false;
      setSaved(answer?.rows ?? []);
      setError(null);
      return true;
    } catch (err) {
      if (isCurrent()) setError(err.message);
      return false;
    }
  }, []);

  useEffect(() => {
    if (signedIn) load();
    return () => { lastLoad.current += 1; };
  }, [signedIn, load]);

  useEffect(() => {
    if (!signedIn || !pricesShown || !pricing) return undefined;
    let cancelled = false;
    getWatchlistQuotes(tokenRef.current)
      .then((answer) => answer, () => ({ failed: true }))
      .then((answer) => { if (!cancelled) setPriced({ round, quotes: answer }); });
    return () => { cancelled = true; };
  }, [signedIn, pricesShown, pricing, round]);

  const refresh = () => {
    if (refreshing) return;
    setRound((count) => count + 1);
    load();
  };

  // Runs one change, and says and gives back how it went. The list is read again even after a failure, because half of it
  // may be done. Nothing waits for the prices.
  const change = async (work, done) => {
    setMessage('');
    let result = done;
    try {
      await work(tokenRef.current);
    } catch (err) {
      result = err.message;
    }
    setRound((count) => count + 1);
    if (!await load()) setUnread((count) => count + 1);
    setMessage(result);
    return result;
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
    () => (saved ? sortWatchlist(mergeWatchlist({ saved, quotes, pricing, scan }), sort) : null),
    [saved, quotes, pricing, scan, sort],
  );

  return {
    signedIn, rows, error, unread, quotes, scan, sort, refreshing, comparing, message, finding,
    has, refresh, add, remove, replace, compareScores, setFinding,
    sortBy: (key) => setSort((current) => nextSort(current, key)),
  };
}
