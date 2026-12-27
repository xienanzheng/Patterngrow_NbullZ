import { Card, RetryButton } from './Card';
import RemoveButton from './RemoveButton';
import SymbolSearch from './SymbolSearch';
import { formatChange, formatPrice, formatSigned } from '../utils/format';
import { BUTTON, directionColor, FOCUS, WIDE } from '../utils/ui';
import { quotesNote, scanNote } from '../utils/watchlist';

function SortHeader({ label, name, sort, onSort, left = false, children }) {
  const active = sort.key === name;
  const arrow = <span aria-hidden="true" className="inline-block w-3 text-center">{active ? (sort.descending ? '↓' : '↑') : ''}</span>;
  return (
    <th scope="col" aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : 'none'} className={`p-0 font-medium ${left ? 'text-left' : 'text-right'}`}>
      {children}
      <button type="button" onClick={() => onSort(name)} className={`min-h-10 rounded-md hover:text-white sm:min-h-8 ${left ? 'pl-1' : ''} ${active ? 'text-zinc-100' : ''} ${FOCUS}`}>
        {left ? null : arrow}{label}{left ? arrow : null}
      </button>
    </th>
  );
}

const CELL = 'py-1 pl-2 text-right align-middle sm:pl-4';

// The price has a column of its own where there is room; on phones and beside the chart it stands above the change.
// The 80% range has one too; on phones it is a line of its own below the row, and beside the chart it is left out.
const priceColumn = (compact) => (compact ? 'hidden' : 'hidden sm:table-cell');
const priceAbove = (compact) => (compact ? '' : 'sm:hidden');

function Row({ row, compact, scanned, active, onSelect, onFind, onRemove }) {
  const { symbol, status, price, changePercent, currency, score, scoreText, range } = row;
  const shownPrice = {
    loading: <span className="text-zinc-400">Loading…</span>,
    not_found: <span className="text-zinc-300">Not found</span>,
    unavailable: <span className="text-xs text-zinc-400">Price not available</span>,
  }[status] ?? formatPrice(price, currency);
  const highlight = active ? 'bg-amber-400/10' : '';
  return (
    <>
      <tr className={highlight}>
        <th scope="row" className="p-0 text-left">
          <button
            type="button"
            aria-current={active || undefined}
            onClick={() => onSelect(symbol)}
            className={`min-h-10 w-full rounded-md ${symbol.length > 8 ? 'max-w-24 break-all sm:max-w-none' : 'whitespace-nowrap'} px-1 text-left text-sm font-semibold text-zinc-100 hover:text-amber-300 ${FOCUS}`}
          >
            {symbol}
          </button>
        </th>
        <td className={`${CELL} ${priceColumn(compact)} whitespace-nowrap text-zinc-100`}>{shownPrice}</td>
        <td className={`${CELL} whitespace-nowrap leading-tight`}>
          <span className={`block text-zinc-100 ${priceAbove(compact)}`}>{shownPrice}</span>
          {status === 'ok' ? <span className={`font-medium ${directionColor(changePercent)}`}>{formatChange(changePercent)}</span> : null}
          {status === 'not_found' ? <button type="button" aria-label={`Find the right ticker for ${symbol}`} onClick={() => onFind(symbol)} className={BUTTON}>Find</button> : null}
        </td>
        {scanned ? (
          <td className={`${CELL} leading-tight`}>
            {score == null ? null : <span className={`block font-medium ${directionColor(scoreText === 'Neutral' ? 0 : score)}`}>{formatSigned(score)}</span>}
            <span className="block text-xs text-zinc-400">{scoreText}</span>
          </td>
        ) : null}
        {scanned && !compact ? (
          <td className={`${CELL} hidden leading-tight text-zinc-100 sm:table-cell`}>{range}</td>
        ) : null}
        {compact ? null : <td className={CELL}><RemoveButton name={symbol} onRemove={() => onRemove(row)} /></td>}
      </tr>
      {/* `scoreText` can already say that there is not enough history. */}
      {!compact && range && range !== scoreText ? (
        <tr className={`!border-t-0 sm:hidden ${highlight}`}>
          <td colSpan={4} className="px-1 pb-2 text-xs text-zinc-300">80% range: {range}</td>
        </tr>
      ) : null}
    </>
  );
}

/**
 * The watchlist. `compact` is the version beside the chart: it opens stocks and adds the one on screen
 * (`current`, or null), while searching, comparing and removing stay on the Watchlist tab (`onOpenTab`).
 */
export default function WatchlistTable({ watchlist, activeSymbol, onSelect, compact = false, current = null, onOpenTab }) {
  const {
    signedIn, rows, error, quotes, scan, sort, refreshing, comparing, message, finding,
    has, refresh, add, remove, replace, compareScores, setFinding, sortBy,
  } = watchlist;
  const missing = finding ? rows?.find((row) => row.symbol === finding) : null;
  const find = (symbol) => {
    setFinding(symbol);
    if (compact) onOpenTab();
  };
  const tab = <button type="button" onClick={onOpenTab} className={BUTTON}>Open list</button>;
  const actions = (
    <div className="flex flex-wrap gap-2">
      <button type="button" aria-disabled={refreshing} onClick={refresh} className={BUTTON}>{refreshing ? 'Refreshing…' : 'Refresh prices'}</button>
      <button type="button" aria-disabled={comparing} onClick={compareScores} className={BUTTON}>{comparing ? 'Comparing…' : 'Compare scores'}</button>
    </div>
  );

  let content;
  if (!signedIn) content = <p className="text-sm text-zinc-300">Sign in to keep a watchlist.</p>;
  else if (!rows && error) {
    content = (
      <>
        <p role="alert" className="text-sm text-zinc-300">The watchlist could not be loaded.</p>
        <RetryButton onRetry={refresh} />
      </>
    );
  } else if (!rows) content = <p className="min-h-20 text-sm text-zinc-400">Loading…</p>;
  else if (!rows.length) {
    content = <p className="text-sm text-zinc-300">Nothing here yet.{compact ? '' : ' Search above for a stock, fund, index or coin to add it.'}</p>;
  } else {
    content = (
      <div className={`${WIDE} ${compact ? 'lg:max-h-[32rem] lg:overflow-y-auto' : ''}`}>
        <table className="w-full text-sm">
          <thead className="text-xs text-zinc-400">
            <tr className="border-b border-zinc-800">
              <SortHeader label="Name" name="name" sort={sort} onSort={sortBy} left />
              <th scope="col" className={`pl-4 text-right font-medium ${priceColumn(compact)}`}>Price</th>
              <SortHeader label="Change" name="change" sort={sort} onSort={sortBy}>
                <span className={`sr-only ${priceAbove(compact)}`}>Price and</span>
              </SortHeader>
              {scan ? <SortHeader label="Score" name="score" sort={sort} onSort={sortBy} /> : null}
              {scan && !compact ? <th scope="col" className="hidden pl-4 text-right font-medium sm:table-cell">80% range</th> : null}
              {compact ? null : <th scope="col"><span className="sr-only">Remove</span></th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800">
            {rows.map((row) => (
              <Row
                key={row.id}
                row={row}
                compact={compact}
                scanned={Boolean(scan)}
                active={row.symbol === activeSymbol}
                onSelect={onSelect}
                onFind={find}
                onRemove={remove}
              />
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <Card title="Watchlist" aside={!signedIn ? null : compact ? tab : rows?.length ? actions : null}>
      {signedIn && !compact ? (
        <div className="mb-3 max-w-md">
          {missing ? <p className="mb-2 text-sm text-zinc-300">{missing.symbol} was not found. The one you choose takes its place.</p> : null}
          <div className="flex gap-2">
            <SymbolSearch
              key={missing?.symbol ?? ''}
              initialText={missing?.symbol}
              label={missing ? `Find the right ticker for ${missing.symbol}` : 'Add by ticker or company name'}
              placeholder="Add a ticker or company"
              onSelect={(symbol) => (missing ? replace(missing, symbol) : add(symbol))}
            />
            {missing ? <button type="button" onClick={() => setFinding(null)} className={BUTTON}>Cancel</button> : null}
          </div>
        </div>
      ) : null}
      <p role="status" className={message ? 'mb-3 text-sm text-zinc-200' : 'sr-only'}>{message}</p>
      {content}
      {compact && signedIn && current && rows && !has(current) ? (
        <button type="button" onClick={() => add(current)} className={`mt-3 w-full ${BUTTON}`}>Add {current}</button>
      ) : null}
      {rows?.length ? (
        <div className="mt-3 space-y-1 text-xs leading-relaxed text-zinc-400">
          {error ? <p className="text-amber-200">The list could not be refreshed. This is how it was last time.</p> : null}
          <p>{quotesNote(quotes)}</p>
          {scan && !compact ? <p>{scanNote(scan)}</p> : null}
        </div>
      ) : null}
    </Card>
  );
}
