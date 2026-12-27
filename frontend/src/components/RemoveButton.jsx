import { useEffect, useRef, useState } from 'react';
import { pressResult } from '../utils/removal';
import { FOCUS } from '../utils/ui';

const CONFIRM_MS = 4000;

/** Does `action` to `name` on the second press. The first one only asks, for a few seconds. While `busy` it does nothing. */
export default function RemoveButton({ name, action = 'Remove', busy = false, onRemove }) {
  const [askedAt, setAskedAt] = useState(null);
  const asking = askedAt != null;
  useEffect(() => {
    if (!asking) return undefined;
    const timer = setTimeout(() => setAskedAt(null), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [asking]);

  // The button goes away with its row, and the focus with it: it goes on to the next row, or to the heading of the card.
  const confirmed = useRef(null); // { card, place } once the answer was yes
  useEffect(() => () => {
    if (!confirmed.current || document.activeElement !== document.body) return;
    const { card, place } = confirmed.current;
    const buttons = card.isConnected ? card.querySelectorAll('[data-remove]') : [];
    const heading = (card.isConnected ? card : document.querySelector('[role="tabpanel"]:not([hidden])'))?.querySelector('h2');
    (buttons[Math.min(place, buttons.length - 1)] ?? heading)?.focus({ preventScroll: true });
  }, []);

  const press = (event) => {
    if (busy) return;
    const result = pressResult(askedAt, event.timeStamp);
    if (result === 'ignore') return;
    setAskedAt(result === 'ask' ? event.timeStamp : null);
    if (result === 'ask') return;
    const card = event.currentTarget.closest('section');
    confirmed.current = { card, place: [...card.querySelectorAll('[data-remove]')].indexOf(event.currentTarget) };
    onRemove();
  };
  const label = action === 'Remove'
    ? <><span aria-hidden="true" className="text-lg leading-none sm:hidden">×</span><span className="hidden sm:inline">Remove</span></>
    : action;
  return (
    <button
      type="button"
      data-remove
      aria-disabled={busy}
      onClick={press}
      onKeyDown={(event) => { if (event.repeat) event.preventDefault(); }} // a held key is one press
      aria-label={asking ? `Confirm: ${action.toLowerCase()} ${name}` : `${action} ${name}`}
      className={`min-h-10 min-w-10 rounded-md px-2 text-xs font-medium transition aria-disabled:cursor-not-allowed aria-disabled:opacity-50 sm:min-h-8 ${FOCUS} ${asking ? 'bg-red-500/15 text-red-200' : 'text-zinc-300 hover:bg-zinc-800 hover:text-white'}`}
    >
      {asking ? 'Confirm?' : label}
    </button>
  );
}
