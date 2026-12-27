// Class names shared by the dashboard, so the same thing looks the same everywhere.
export const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400';
export const PANEL = 'min-w-0 rounded-lg border border-zinc-800 bg-zinc-900/60 p-4';
// A button that is only busy for a moment gets aria-disabled: `disabled` would drop the keyboard focus.
export const BUTTON = `inline-flex min-h-10 items-center justify-center rounded-md border border-zinc-700 px-3 text-sm font-medium text-zinc-200 transition hover:border-zinc-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 sm:min-h-9 ${FOCUS}`;
// The one main action of a form.
export const PRIMARY = `inline-flex min-h-10 items-center justify-center rounded-md bg-amber-400 px-4 text-sm font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 sm:min-h-9 ${FOCUS}`;
export const FIELD = `min-h-10 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 text-base text-zinc-100 placeholder:text-zinc-400 sm:min-h-9 sm:text-sm ${FOCUS}`;
// A link inside or under a text. The padding is room for a finger.
export const LINK = `py-3 text-amber-300 underline decoration-amber-300/40 underline-offset-2 hover:decoration-amber-300 ${FOCUS}`;

// Around a table that can be wider than its card: it scrolls there, not the page. `relative` holds its hidden labels
// inside, and the padding keeps focus rings whole.
export const WIDE = 'relative -mx-1 overflow-x-auto px-1';

/** Green for a rise and red for a fall. Never the only sign of direction: the number carries + or −. */
export const directionColor = (value) => (!value ? 'text-zinc-300' : value > 0 ? 'text-emerald-400' : 'text-red-400');
