import { useCallback, useEffect, useRef, useState } from 'react';
import { getPreferences, updatePreferences } from '../services/api';

const SAVE_DELAY_MS = 1500;
// The dashboard waits for this answer before its first request, so it must not hang.
const LOAD_TIMEOUT_MS = 8000;

// `loaded` is true only after the server answered. "Loaded and empty" is a new
// user whose settings may be saved; "failed to load" is not.
export function useUserPreferences(accessToken) {
  const [state, setState] = useState({ preferences: null, loading: true, loaded: false });
  const timerRef = useRef(null);
  const savedRef = useRef(null); // the settings of the last request, so the same ones are not sent again
  const tokenRef = useRef(accessToken);
  const signedIn = Boolean(accessToken);

  // The token is renewed about once an hour. That must not reload the settings.
  useEffect(() => {
    tokenRef.current = accessToken;
  }, [accessToken]);

  useEffect(() => {
    if (!signedIn) {
      setState({ preferences: null, loading: false, loaded: false });
      return undefined;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), LOAD_TIMEOUT_MS);
    let cancelled = false;
    getPreferences(tokenRef.current, { signal: controller.signal })
      .then((data) => {
        if (!cancelled) setState({ preferences: data?.preferences ?? null, loading: false, loaded: true });
      })
      .catch(() => {
        // The page runs on defaults and, because nothing was loaded, saves nothing.
        if (!cancelled) setState({ preferences: null, loading: false, loaded: false });
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [signedIn]);

  const save = useCallback((prefs) => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      const text = JSON.stringify(prefs);
      if (!tokenRef.current || text === savedRef.current) return;
      savedRef.current = text;
      updatePreferences(prefs, tokenRef.current).catch(() => {
        // best-effort — silent failure
        savedRef.current = null;
      });
    }, SAVE_DELAY_MS);
  }, []);

  return { ...state, save };
}
