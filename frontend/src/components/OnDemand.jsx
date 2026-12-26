import { Suspense } from 'react';
import ErrorBoundary from './ErrorBoundary';

/** Room for a part of the page whose code is only fetched when it is shown. */
export default function OnDemand({ children }) {
  return (
    <ErrorBoundary section>
      <Suspense fallback={<p role="status" className="min-h-40 text-sm text-zinc-400">Loading…</p>}>{children}</Suspense>
    </ErrorBoundary>
  );
}
