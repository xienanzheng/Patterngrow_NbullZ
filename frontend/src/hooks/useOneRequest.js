import { useCallback, useRef, useState } from 'react';

/** `run` starts a request, and does nothing while the one before is still out. `busy` is for the button. */
export function useOneRequest() {
  const [busy, setBusy] = useState(false);
  const isOut = useRef(false);
  const run = useCallback(async (request) => {
    if (isOut.current) return;
    isOut.current = true;
    setBusy(true);
    try {
      await request();
    } finally {
      isOut.current = false;
      setBusy(false);
    }
  }, []);
  return [busy, run];
}
