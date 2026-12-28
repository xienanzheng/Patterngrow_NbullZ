import { useState } from 'react';
import { oneAtATime } from '../utils/oneRequest';

/** `run` as in oneAtATime, and `busy` for the button. */
export function useOneRequest() {
  const [busy, setBusy] = useState(false);
  const [run] = useState(() => oneAtATime(setBusy));
  return [busy, run];
}
