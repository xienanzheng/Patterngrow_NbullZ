import { useEffect, useState } from 'react';
import { FOCUS } from '../utils/ui';

const CONFIRM_MS = 4000;

/** Does `action` to `name` on the second press. The first one only asks, for a few seconds. */
export default function RemoveButton({ name, action = 'Remove', onRemove }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return undefined;
    const timer = setTimeout(() => setAsking(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [asking]);

  const press = () => {
    setAsking(!asking);
    if (asking) onRemove();
  };
  const label = action === 'Remove'
    ? <><span aria-hidden="true" className="text-lg leading-none sm:hidden">×</span><span className="hidden sm:inline">Remove</span></>
    : action;
  return (
    <button
      type="button"
      onClick={press}
      aria-label={asking ? `Confirm: ${action.toLowerCase()} ${name}` : `${action} ${name}`}
      className={`min-h-10 min-w-10 rounded-md px-2 text-xs font-medium transition sm:min-h-8 ${FOCUS} ${asking ? 'bg-red-500/15 text-red-200' : 'text-zinc-300 hover:bg-zinc-800 hover:text-white'}`}
    >
      {asking ? 'Confirm?' : label}
    </button>
  );
}
