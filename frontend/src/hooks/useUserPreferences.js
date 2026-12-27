import { useCallback, useEffect, useRef, useState } from 'react';
import { getPreferences, updatePreferences } from '../services/api';
import { preferencesToSave, stillPending } from '../utils/dashboardState';

const SAVE_DELAY_MS = 1500;
// The dashboard waits for this answer before its first request, so it must not hang.
const LOAD_TIMEOUT_MS = 8000;

const NOT_LOADED = 'Your saved preferences could not be loaded, so changes are not saved to your account. Reload the page to try again.';
const NOT_SAVED = 'Your preferences could not be saved to your account. The next change tries again.';
const NOT_KEPT = 'This site cannot keep these preferences in your account yet. The strategy and the second opinion stay in this browser, and the rest lasts until you reload the page.';

// `loaded` is true only after the server answered. "Loaded and empty" is a new
// user whose settings may be saved; "failed to load" is not.
// `problem` says why the account does not keep what is chosen here, or is null.
export function useUserPreferences(accessToken) {
  const [state, setState] = useState({ preferences: null, loading: true, loaded: false });
  const [problem, setProblem] = useState(null);
  const timerRef = useRef(null);
  const savedRef = useRef(null); // the settings of the last request, so the same ones are not sent again
  const pendingRef = useRef({}); // see preferencesToSave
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
        if (cancelled) return;
        setState({ preferences: null, loading: false, loaded: false });
        setProblem(NOT_LOADED);
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [signedIn]);

  // These go with the next saves until one has succeeded.
  const giveAccount = useCallback((settings) => {
    pendingRef.current = { ...pendingRef.current, ...settings };
  }, []);

  const save = useCallback((prefs) => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      const body = preferencesToSave({ prefs, pending: pendingRef.current, last: savedRef.current });
      if (!tokenRef.current || !body) return;
      savedRef.current = prefs;
      updatePreferences(body, tokenRef.current)
        .then(({ preferences }) => {
          // Before backend/sql/my_page.sql has been run, the answer lacks the newer settings: they were not saved.
          const kept = 'horizon_days' in preferences;
          if (kept) pendingRef.current = stillPending(pendingRef.current, body);
          setProblem(kept ? null : NOT_KEPT);
        })
        .catch(() => {
          savedRef.current = null;
          setProblem(NOT_SAVED);
        });
    }, SAVE_DELAY_MS);
  }, []);

  return { ...state, problem, save, giveAccount };
}
