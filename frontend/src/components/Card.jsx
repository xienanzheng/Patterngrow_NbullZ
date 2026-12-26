import { useId, useState } from 'react';
import { FOCUS, PANEL } from '../utils/ui';

/** A panel with a heading. `aside` sits on the right of the heading. */
export function Card({ title, aside, className = '', children, ...props }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={`${PANEL} ${className}`} {...props}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id={id} className="text-sm font-semibold text-zinc-100">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** A panel that starts closed. Its content is only built once it has been opened. */
export function FoldedCard({ title, note, children, ...props }) {
  const [opened, setOpened] = useState(false);
  return (
    <details
      className="group min-w-0 rounded-lg border border-zinc-800 bg-zinc-900/60"
      onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}
      {...props}
    >
      <summary className={`flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-lg px-4 py-2 [&::-webkit-details-marker]:hidden ${FOCUS}`}>
        <svg viewBox="0 0 12 12" aria-hidden="true" className="h-3 w-3 shrink-0 text-zinc-400 transition-transform group-open:rotate-90">
          <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <span className="min-w-0">
          <span className="text-sm font-semibold text-zinc-100">{title}</span>
          {note ? <span className="ml-3 text-xs text-zinc-400">{note}</span> : null}
        </span>
      </summary>
      {opened ? <div className="border-t border-zinc-800 p-4">{children}</div> : null}
    </details>
  );
}

/** One figure with its name, for use inside a <dl>. */
export function Figure({ label, value, note, className = 'text-zinc-100' }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-zinc-400">{label}</dt>
      <dd>
        <span className={`text-sm font-semibold ${className}`}>{value}</span>
        {note ? <span className="mt-0.5 block text-xs leading-snug text-zinc-400">{note}</span> : null}
      </dd>
    </div>
  );
}
