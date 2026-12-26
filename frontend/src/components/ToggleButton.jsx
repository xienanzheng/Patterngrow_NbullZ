import { FOCUS } from '../utils/ui';

/** A button that stays pressed. The tick says "on" without relying on colour; the choices of one do without. */
export default function ToggleButton({ pressed, tick = true, children, ...props }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={`min-h-10 min-w-10 rounded-md px-2.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-8 ${FOCUS} ${
        pressed ? 'bg-amber-400/15 text-amber-200' : 'text-zinc-300 hover:bg-zinc-800'
      }`}
      {...props}
    >
      {pressed && tick ? <span aria-hidden="true">✓ </span> : null}{children}
    </button>
  );
}
