import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Loads something that belongs to the signed-in reader with `load(accessToken)`, each time its section is `shown`.
 * `data` is null until it has arrived, and stays when a later load fails; `error` is why the last one did. `setData`
 * is for a change the server has already confirmed.
 */
export function useAccountData(load, accessToken, shown = true) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const lastLoad = useRef(0);

  const reload = useCallback(async () => {
    lastLoad.current += 1;
    const thisLoad = lastLoad.current;
    let next;
    try {
      next = { data: await load(accessToken) };
    } catch (err) {
      next = { error: err.message };
    }
    if (thisLoad !== lastLoad.current) return;
    if (next.data) setData(next.data);
    setError(next.error ?? null);
  }, [load, accessToken]);

  // An answer that is on its way when the section is hidden is still kept.
  useEffect(() => {
    if (accessToken && shown) reload();
  }, [accessToken, shown, reload]);

  return { data, error, reload, setData };
}
