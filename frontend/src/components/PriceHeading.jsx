import { formatChange, formatPrice, formatSigned, priceDecimals } from '../utils/format';
import { directionColor, FOCUS } from '../utils/ui';

/** Symbol, company, price and its change since the previous close. `headingRef` can take the focus. */
export default function PriceHeading({ symbol, name, quote, currency, loading, headingRef, className = '' }) {
  const price = quote?.regularMarketPrice ?? null;
  const previous = quote?.regularMarketPreviousClose ?? null;
  const change = price != null && previous != null ? price - previous : null;
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
      <h1 ref={headingRef} tabIndex={-1} className={`min-w-0 text-xl font-semibold text-zinc-50 ${FOCUS}`}>
        {symbol}{name ? <span className="ml-1 text-base font-normal text-zinc-300"> {name}</span> : null}
      </h1>
      <p className={`flex flex-wrap items-baseline gap-x-2 ${className}`}>
        <span className="text-2xl font-semibold text-zinc-50">{formatPrice(price, currency)}</span>
        {change != null ? (
          <>
            <span className={`text-sm font-medium ${directionColor(change)}`}>
              {formatSigned(change, priceDecimals(price))} ({formatChange((change / previous) * 100)})
            </span>
            <span className="text-xs text-zinc-400">since the previous close</span>
          </>
        ) : <span className="text-sm text-zinc-400">{loading ? 'Loading…' : price != null ? 'Change not available' : 'Price not available'}</span>}
      </p>
    </div>
  );
}
