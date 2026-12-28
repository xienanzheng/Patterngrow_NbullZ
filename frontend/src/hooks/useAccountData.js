import { useCallback, useEffect, useRef, useState } from 'react';
import { keepEarlier } from '../utils/home';

/**
 * Loads something that belongs to the signed-in reader with `load(accessToken)`, each time its section is `shown`, and
 * again when `subject`, a text for what it is about, changes meanwhile. An answer that is younger than `keepMs` is then asked
 * for again only once it is that old, or by `reload`. `data` is null until it has arrived, and stays when a later load fails; `error` is why
 * the last one did, and `loading` is true while one is out. An answer that is `missing` some parts keeps the earlier ones.
 * `setData` is for a change the server has already confirmed.
 */
export function useAccountData(load, accessToken, shown = true, subject = null, keepMs = 0) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const lastLoad = useRef(0);
  const answeredAt = useRef(-Infinity);

  const reload = useCallback(async () => {
    lastLoad.current += 1;
    const thisLoad = lastLoad.current;
    setLoading(true);
    let next;
    try {
      next = { data: await load(accessToken) };
    } catch (err) {
      next = { error: err.message };
    }
    if (thisLoad !== lastLoad.current) return;
    if (next.data) {
      answeredAt.current = Date.now();
      setData((before) => keepEarlier(before, next.data));
    }
    setError(next.error ?? null);
    setLoading(false);
  }, [load, accessToken]);

  // An answer that is on its way when the section is hidden is still kept.
  useEffect(() => {
    if (!accessToken || !shown) return undefined;
    const wait = keepMs - Math.abs(Date.now() - answeredAt.current); // the clock can have been set back
    if (wait <= 0) {
      reload();
      return undefined;
    }
    const timer = setTimeout(reload, wait);
    return () => clearTimeout(timer);
  }, [accessToken, shown, subject, keepMs, reload]);

  return { data, error, loading, reload, setData };
}
