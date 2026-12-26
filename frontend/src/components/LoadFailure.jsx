import { BUTTON } from '../utils/ui';

/** Says at the top of a page what could not be loaded, with a way to try again. */
export default function LoadFailure({ onRetry, children }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-red-400/40 bg-red-500/10 px-4 py-3 text-sm text-red-100">
      <p>{children}</p>
      <button type="button" onClick={onRetry} className={BUTTON}>Try again</button>
    </div>
  );
}
