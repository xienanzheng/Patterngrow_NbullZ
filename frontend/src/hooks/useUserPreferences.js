import { useCallback, useEffect, useRef, useState } from 'react';
import { getPreferences, updatePreferences } from '../services/api';
import { accountKeeps, NOT_KEPT, preferencesToSave, stillPending } from '../utils/dashboardState';

const SAVE_DELAY_MS = 1500;
// The dashboard waits for this answer before its first request, so it must not hang.
const LOAD_TIMEOUT_MS = 8000;

const NOT_LOADED = 'Your saved preferences could not be loaded, so changes are not saved to your account. Reload the page to try again.';
const NOT_SAVED = 'Your preferences could not be saved to your account. The next change tries again.';

// `loaded` is true only after the server answered. "Loaded and empty" is a new
// user whose settings may be saved; "failed to load" is not.
// `problem` says why the account does not keep what is chosen here, or is null. `kept` is true once it is known to.
export function useUserPreferences(accessToken) {
  const [state, setState] = useState({ preferences: null, loading: true, loaded: false });
  const [failure, setFailure] = useState(null);
  const [kept, setKept] = useState(null); // see accountKeeps
  const waitingRef = useRef(null); // the delayed save as { prefs, timer }, or null
  const sendingRef = useRef(null); // the last save that was sent, a promise that never fails, or null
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
        if (cancelled) return;
        setState({ preferences: data?.preferences ?? null, loading: false, loaded: true });
        setKept(accountKeeps(data));
      })
      .catch(() => {
        // The page runs on defaults and, because nothing was loaded, saves nothing.
        if (cancelled) return;
        setState({ preferences: null, loading: false, loaded: false });
        setFailure(NOT_LOADED);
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

  /** Sends the save that waits, if there is one, and gives the last save that was sent. */
  const send = useCallback(() => {
    if (!waitingRef.current) return sendingRef.current;
    const { prefs, timer } = waitingRef.current;
    clearTimeout(timer);
    waitingRef.current = null;
    const body = preferencesToSave({ prefs, pending: pendingRef.current, last: savedRef.current });
    if (!tokenRef.current || !body) return sendingRef.current;
    savedRef.current = prefs;
    sendingRef.current = updatePreferences(body, tokenRef.current)
      .then((answer) => {
        const keeps = accountKeeps(answer);
        if (keeps) pendingRef.current = stillPending(pendingRef.current, body);
        setKept(keeps);
        setFailure(null);
      })
      .catch(() => {
        savedRef.current = null;
        setFailure(NOT_SAVED);
      });
    return sendingRef.current;
  }, []);

  const save = useCallback((prefs) => {
    clearTimeout(waitingRef.current?.timer);
    waitingRef.current = { prefs, timer: setTimeout(send, SAVE_DELAY_MS) };
  }, [send]);

  // A hidden page may be about to close, and a phone can stop it without another event. The reader can also leave for
  // another page of this site, which only takes this one away.
  useEffect(() => {
    const sendWhenHidden = () => { if (document.visibilityState === 'hidden') send(); };
    document.addEventListener('visibilitychange', sendWhenHidden);
    return () => {
      document.removeEventListener('visibilitychange', sendWhenHidden);
      send();
    };
  }, [send]);

  return { ...state, problem: failure ?? (kept === false ? NOT_KEPT : null), kept, save, send, giveAccount };
}
